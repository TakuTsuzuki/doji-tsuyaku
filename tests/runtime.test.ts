import {beforeEach,describe,it,expect,vi} from 'vitest'
import {accessContext,type Access} from '../src/main/browser/access'
import type {Event} from '../src/shared/browser/protocol'
const fake=vi.hoisted(()=>({stt:[] as any[],calls:[] as any[],speech:[] as string[],hold:false,resolve:undefined as undefined|(()=>void),inputDelta:'Hello'}))
vi.mock('../src/main/pipeline/stt/openaiSpeech',()=>({OpenAiRealtimeStt:class{async start(options:any){const state={options,closed:false,sendAudio:vi.fn(),flush:async()=>{options.onEvent({utteranceId:'one',text:'Hello',isFinal:true,startMs:0,endMs:50})},close:async()=>{state.closed=true}};fake.stt.push(state);return state}}}))
vi.mock('../src/main/pipeline/llm',()=>({browserLlm:()=>({label:'mock',fastModel:'test',qualityModel:'test',local:false,client:{chat:{completions:{create:async(req:any)=>{fake.calls.push(req);if(!req.stream)return{choices:[{message:{content:JSON.stringify({overview:'Test meeting',topics:[{title:'Plan',startTurn:'T1',summary:'Test tomorrow',points:['Test tomorrow']}],decisions:[],actions:[],openQuestions:[],offTopicTurns:[]})}}]};return(async function*(){if(fake.hold)await new Promise<void>(resolve=>{fake.resolve=resolve});yield{choices:[{delta:{content:'こんにちは'}}]}})()}}},audio:{speech:{create:async(req:any)=>{fake.speech.push(req.input);return new Response(new Uint8Array([1,0,2,0,3,0]))}}}}})}))
vi.mock('../src/main/pipeline/translate/realtimeSpeech',()=>({RealtimeTranslateSession:class{constructor(_key:string,_lang:string,private cb:any){}sendAudio24(){this.cb.onEvent({kind:'inputTranscript',delta:fake.inputDelta});this.cb.onEvent({kind:'outputTranscript',delta:'こんにちは'});this.cb.onEvent({kind:'audio',pcm:Buffer.from([1,0])})}async finishInput(){this.cb.onEvent({kind:'audio',pcm:Buffer.from([2,0])})}close(){}}}))
import {BrowserRuntime} from '../src/main/browser/runtime'
function setup(){const owner:Access={key:'sk-test-only',expiresAt:Date.now()+10000,abort:new AbortController(),sockets:new Set()};const events:Event[]=[];const runtime=new BrowserRuntime(owner,e=>events.push(e));return{owner,events,runtime,send:(cmd:any)=>accessContext.run(owner,()=>runtime.command(cmd))}}
beforeEach(()=>{fake.inputDelta='Hello';fake.stt=[];fake.calls=[];fake.speech=[];fake.hold=false;fake.resolve=undefined})
describe('provider composition',()=>{
 it('consecutive waits for terminal STT and preserves PCM through done',async()=>{const s=setup();await s.send({type:'start',id:'a',mode:'consecutive',source:'en',target:'ja',context:''});await s.send({type:'audio',id:'a',pcm:Buffer.alloc(4800).toString('base64')});await s.send({type:'finish',id:'a'});expect(fake.stt[0].sendAudio).toHaveBeenCalledOnce();expect(fake.calls).toHaveLength(1);expect(fake.speech).toEqual(['こんにちは']);const output=s.events.filter(e=>e.type==='audio').map(e=>Buffer.from(e.pcm,'base64'));expect(Buffer.concat(output)).toEqual(Buffer.from([1,0,2,0,3,0]));expect(s.events.at(-1)?.type).toBe('done');s.runtime.close()})
 it('cancel fences a late translation and prevents TTS',async()=>{const s=setup();await s.send({type:'start',id:'a',mode:'consecutive',source:'en',target:'ja',context:''});fake.hold=true;const finish=s.send({type:'finish',id:'a'});await vi.waitFor(()=>expect(fake.resolve).toBeDefined());await s.send({type:'cancel',id:'a'});const before=s.events.length;fake.resolve!();await finish;expect(s.events).toHaveLength(before);expect(fake.speech).toEqual([]);s.runtime.close()})
 it('simultaneous drains final PCM then finalizes transcript',async()=>{const s=setup();await s.send({type:'start',id:'s',mode:'simul',source:'en',target:'ja',context:''});await s.send({type:'audio',id:'s',pcm:Buffer.alloc(4800).toString('base64')});await s.send({type:'finish',id:'s'});expect(s.events.filter(e=>e.type==='audio')).toHaveLength(2);expect(s.events.filter(e=>e.type==='segment').at(-1)).toMatchObject({segment:{isFinal:true,text:'Hello'}});expect(s.events.at(-1)?.type).toBe('done');s.runtime.close()})
 it('listening translates the final source and drains the queue',async()=>{const s=setup();await s.send({type:'start',id:'l',mode:'listen',source:'en',target:'ja',context:''});await s.send({type:'finish',id:'l'});expect(s.events.filter(e=>e.type==='segment').at(-1)).toMatchObject({segment:{translations:{ja:'こんにちは'}}});expect(s.events.at(-1)?.type).toBe('done');s.runtime.close()})
 it('minutes uses inherited composition and source invariants',async()=>{const s=setup();await s.send({type:'minutes',id:'m',target:'en',segments:[{id:'s1',speaker:'me',lang:'en',text:'Test tomorrow.',startMs:0,isFinal:true}]});expect(s.events.find(e=>e.type==='text')).toMatchObject({type:'text',text:expect.stringContaining('Test meeting')});expect(s.events.at(-1)?.type).toBe('done');s.runtime.close()})
 it('audio frames in flight after an operation ends are dropped without failing the socket',async()=>{const s=setup();const pcm=Buffer.alloc(4800).toString('base64');await s.send({type:'start',id:'c',mode:'listen',source:'en',target:'ja',context:''});await s.send({type:'cancel',id:'c'});await expect(s.send({type:'audio',id:'c',pcm})).resolves.toBeUndefined();await expect(s.send({type:'audio',id:'never-started',pcm})).resolves.toBeUndefined();s.runtime.close()})
 it('limits reject only the new request and keep the socket usable',async()=>{
  const s=setup()
  for(let i=0;i<20;i++)await s.send({type:'write',id:`w${i}`,target:'ja',text:'Hello',context:''})
  await expect(s.send({type:'write',id:'over',target:'ja',text:'Hello',context:''})).resolves.toBeUndefined()
  expect(s.events.filter(e=>e.type==='error').map(e=>e.id)).toEqual(['over'])
  s.runtime.close()
 })
 it('long simultaneous sessions are split into bounded rows',async()=>{
  const s=setup();const pcm=Buffer.alloc(4800).toString('base64')
  await s.send({type:'start',id:'s',mode:'simul',source:'en',target:'ja',context:''})
  fake.inputDelta='x'.repeat(599)+'.';await s.send({type:'audio',id:'s',pcm})
  fake.inputDelta='Next';await s.send({type:'audio',id:'s',pcm})
  await s.send({type:'finish',id:'s'})
  const rows=s.events.flatMap(e=>e.type==='segment'?[e.segment]:[])
  expect(rows.find(r=>r.id==='s-live'&&r.isFinal)?.text).toHaveLength(600)
  expect(rows.filter(r=>r.id==='s-live-1').at(-1)).toMatchObject({text:'Next',isFinal:true})
  s.runtime.close()
 })
 it('expiry suppresses late output',async()=>{const s=setup();fake.hold=true;const writing=s.send({type:'write',id:'w',target:'ja',text:'Hello',context:''});await vi.waitFor(()=>expect(fake.resolve).toBeDefined());s.owner.abort.abort();fake.resolve!();await writing;expect(s.events).toEqual([]);s.runtime.close()})
})
