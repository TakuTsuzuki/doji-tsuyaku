import {describe,it,expect,vi} from 'vitest'
import {Sessions,access,accessContext} from '../src/main/browser/access'
import {parseCommand} from '../src/shared/browser/protocol'
const invite='test-invite-that-is-long-enough',key='sk-test-key-never-sent-to-a-provider'
describe('server-owned sessions',()=>{
 it('rejects the .env.example placeholder as an access token',()=>{expect(()=>new Sessions('replace-with-at-least-24-random-characters',Date.now()+10000)).toThrow()})
 it('rejects wrong invitation and malformed credentials',()=>{const s=new Sessions(invite,Date.now()+10000);expect(()=>s.create('wrong',key)).toThrow();expect(()=>s.create(invite,'bad')).toThrow();s.close()})
 it('expiry aborts work and cannot be reset by login',()=>{vi.useFakeTimers();try{const s=new Sessions(invite,Date.now()+1000),token=s.create(invite,key),value=s.get(token)!;const close=vi.fn();value.sockets.add(close);vi.advanceTimersByTime(1001);s.sweep();expect(value.abort.signal.aborted).toBe(true);expect(value.key).toBe('');expect(close).toHaveBeenCalledOnce();expect(()=>s.create(invite,key)).toThrow();s.close()}finally{vi.useRealTimers()}})
 it('separates credentials across interleaved awaits',async()=>{const s=new Sessions(invite,Date.now()+10000),a=s.get(s.create(invite,key+'A'))!,b=s.get(s.create(invite,key+'B'))!;const seen=await Promise.all([accessContext.run(a,async()=>{await new Promise(r=>setTimeout(r,15));return access().key}),accessContext.run(b,async()=>{await new Promise(r=>setTimeout(r,1));return access().key})]);expect(seen).toEqual([key+'A',key+'B']);s.close();expect(()=>accessContext.run(a,access)).toThrow()})
})
describe('wire input',()=>{
 it('rejects unsupported language, unbounded text and malformed audio',()=>{for(const command of [{type:'start',id:'a',source:'ja',target:'xx',mode:'listen',context:''},{type:'write',id:'a',target:'en',context:'',text:'a'.repeat(12001)},{type:'audio',id:'a',pcm:'!!'},{type:'minutes',id:'a',target:'ja',segments:[{id:'s',lang:'ja',text:'hello',speaker:'me',isFinal:true,startMs:Infinity}]}])expect(()=>parseCommand(command)).toThrow()})
 it('copies only allowed minutes fields',()=>{const value=parseCommand({type:'minutes',id:'m',target:'ja',segments:[{id:'s',text:'hi',speaker:'me',lang:'ja',isFinal:true,startMs:0,apiKey:'never-forward'}]});expect(JSON.stringify(value)).not.toContain('apiKey')})
})
