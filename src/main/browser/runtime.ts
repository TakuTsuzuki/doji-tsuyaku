import type { Command, Event, Mode } from '../../shared/browser/protocol'
import type { Lang, TranscriptSegment } from '../../shared/types'
import { compareTranscriptSegments } from '../../shared/transcriptTimeline'
import { downsample48to16, downsample48to24, toArrayBuffer } from '../../shared/pcm'
import { OpenAiRealtimeStt } from '../pipeline/stt/openaiSpeech'
import type { SttSession } from '../pipeline/stt/SttProvider'
import { RealtimeTranslateSession } from '../pipeline/translate/realtimeSpeech'
import { LlmTranslator } from '../pipeline/translate/openai'
import { composeDraft } from '../minutesV2/compose'
import { renderComposedMinutes } from '../../shared/minutesV2/render'
import { config } from '../config'
import { browserLlm } from '../pipeline/llm'
import { accessContext, type Access } from './access'
import { createEpochRegistry } from '../kernel/epoch'
import { UtteranceScope } from '../runtime/UtteranceScope'

interface Operation {
 id:string; access:Access; scope:UtteranceScope; mode?:Mode; source?:Lang; target:Lang; context:string
 stt?:SttSession; realtime?:RealtimeTranslateSession; chain:Promise<void>; pending:number
 segments:Map<string,TranscriptSegment>; finishing:boolean; bytes:number; started:number
 cleanup():void
}
const SIMUL_ROW_SOFT=600,SIMUL_ROW_HARD=2000
const bounded = async <T>(promise:Promise<T>,ms:number):Promise<T> => {
 let timer:ReturnType<typeof setTimeout>
 try{return await Promise.race([promise,new Promise<T>((_,reject)=>{timer=setTimeout(()=>reject(new Error('operation-timeout')),ms)})])}
 finally{clearTimeout(timer!)}
}
/** Browser-specific composition root. Provider contracts, epoch fencing and minutes composition are inherited. */
export class BrowserRuntime {
 private operations=new Map<string,Operation>()
 private epochs=createEpochRegistry()
 private meeting=this.epochs.openExpected({kind:'meeting',resourceId:crypto.randomUUID()},null)
 private startedAt=Date.now()
 private count=0
 private rateWindow=Date.now()
 constructor(private owner:Access,private emit:(event:Event)=>void){}
 async command(command:Command):Promise<void> {
  if(this.owner.abort.signal.aborted||Date.now()>=this.owner.expiresAt)throw new Error('access-expired')
  const current=this.operations.get(command.id)
  if(command.type==='cancel'){if(current)this.cancel(current);return}
  if(command.type==='audio'){
   // Frames already in flight when an operation ends (finish, cancel, server-side failure) are dropped, not fatal to the socket.
   if(!current||current.finishing)return
   if(!current.mode)throw new Error('audio-not-active')
   const pcm=Buffer.from(command.pcm,'base64')
   if(pcm.length%6||pcm.length>9600||pcm.length===0)throw new Error('invalid-pcm')
   current.bytes+=pcm.length
   // 48 kHz mono int16; a bounded two-second network burst, never unlimited queued audio.
   if(current.bytes>96_000*(2+(Date.now()-current.started)/1000)||current.bytes>96_000*3600)throw new Error('audio-limit')
   const samples=new Int16Array(pcm.buffer.slice(pcm.byteOffset,pcm.byteOffset+pcm.length))
   accessContext.run(current.access,()=>{
    if(current.realtime)current.realtime.sendAudio24(toArrayBuffer(new Uint8Array(downsample48to24(samples).buffer)))
    else if(current.stt)current.stt.sendAudio(Buffer.from(downsample48to16(samples).buffer))
    else throw new Error('audio-not-ready')
   });return
  }
  if(command.type==='finish'){
   if(!current||current.finishing)return
   current.finishing=true
   await accessContext.run(current.access,async()=>{
    try{
     if(current.realtime){await bounded(current.realtime.finishInput(),30_000);for(const segment of current.segments.values())if(!segment.isFinal)this.send(current,{type:"segment",id:current.id,segment:{...segment,isFinal:true}})}
     if(current.stt){await bounded(Promise.resolve(current.stt.flush?.()),15_000);await current.stt.close()}
     await current.chain
     if(current.mode==='consecutive'){
      const text=[...current.segments.values()].filter(s=>s.isFinal).sort(compareTranscriptSegments).map(s=>s.text).join('\n')
      if(!text.trim())throw new Error('no-transcript')
      const translated=await this.translate(current,text,'subtitle')
      this.send(current,{type:'segment',id:current.id,segment:{id:`${current.id}-translation`,speaker:'me',lang:current.source!,text:'',translations:{[current.target]:translated},isFinal:true,startMs:current.started-this.startedAt}})
      await this.speech(current,translated)
     }
     this.send(current,{type:'done',id:current.id})
    }catch{this.fail(current)}finally{this.cancel(current)}
   });return
  }
  // Limits reject only the new request; the socket and the work already running on it stay alive.
  const reject=(message:string)=>{this.emit({type:'error',id:command.id,message})}
  if(current){reject('同じ処理がすでに実行中です。');return}
  if(this.operations.size>=3){reject('同時に実行できる処理は3件までです。終わってから再試行してください。');return}
  if(Date.now()-this.rateWindow>60_000){this.rateWindow=Date.now();this.count=0}
  if(++this.count>20){reject('操作が多すぎます。1分ほど待ってから再試行してください。');return}
  if(!this.meeting.ok)throw new Error('meeting-closed')
  const id=command.id
  const opened=UtteranceScope.create(this.epochs,this.meeting.token,id,this.epochs.currentEpoch({kind:'utterance',resourceId:`${this.meeting.token.key.resourceId}:${id}`}))
  if(!opened.ok)throw new Error('stale-operation')
  const abort=new AbortController()
  const op:Operation={id,scope:opened.scope,access:{...this.owner,abort,sockets:new Set()},target:command.target,context:'context' in command?command.context:'',segments:new Map(),chain:Promise.resolve(),pending:0,finishing:false,bytes:0,started:Date.now(),cleanup:()=>{}}
  const expired=()=>this.cancel(op)
  this.owner.abort.signal.addEventListener('abort',expired,{once:true})
  const limit=setTimeout(()=>{this.fail(op);this.cancel(op)},command.type==='start'?3600_000:120_000)
  op.cleanup=()=>{clearTimeout(limit);this.owner.abort.signal.removeEventListener('abort',expired)}
  this.operations.set(id,op)
  await accessContext.run(op.access,async()=>{
   try{
    if(command.type==='write'){
     const text=await this.translate(op,command.text,'speak')
     this.send(op,{type:'text',id,text});this.send(op,{type:'done',id});this.cancel(op)
    }else if(command.type==='minutes'){
     const result=await composeDraft({segments:command.segments,backend:'cloud',llm:browserLlm(),lang:command.target,calendar:null,glossary:[],signal:op.access.abort.signal})
     this.send(op,{type:'text',id,text:renderComposedMinutes(result.composed,result.roster,result.turns)})
     this.send(op,{type:'done',id});this.cancel(op)
    }else{
     op.mode=command.mode;op.source=command.source
     if(command.mode==='simul'){
      // A long simultaneous session is split into rows, so each update resends one bounded row (not the whole meeting)
      // and every row stays within the minutes request limits. Translation lags the source, so a split row can carry
      // the tail of the previous row's translation.
      let original='',translated='',part=0,partStarted=op.started
      const row=(isFinal:boolean):TranscriptSegment=>({id:part?`${id}-live-${part}`:`${id}-live`,speaker:'me',lang:command.source,text:original,translations:{[op.target]:translated},isFinal,startMs:partStarted-this.startedAt})
      op.realtime=new RealtimeTranslateSession(op.access.key,op.target,{onEvent:event=>{
       if(event.kind==='error'){this.fail(op);this.cancel(op);return}
       if(event.kind==='audio')this.send(op,{type:'audio',id,pcm:event.pcm.toString('base64'),rate:24000})
       else{
        if(event.kind==='inputTranscript')original+=event.delta
        else translated+=event.delta
        const sentenceEnd=/[。．.!?！？]\s*$/.test(original)
        const split=event.kind==='inputTranscript'&&(original.length>=SIMUL_ROW_HARD||(original.length>=SIMUL_ROW_SOFT&&sentenceEnd))
        const segment=row(split)
        op.segments.set(segment.id,segment);this.send(op,{type:'segment',id,segment})
        if(split){part++;original='';translated='';partStarted=Date.now()}
       }
      }})
     }else{
      op.stt=await new OpenAiRealtimeStt(config.openaiStt).start({language:command.source,sampleRate:16000,onError:()=>{this.fail(op);this.cancel(op)},onEvent:event=>{
       if(!op.scope.canCommit())return
       const segment:TranscriptSegment={id:`${id}-${event.utteranceId}`,speaker:command.mode==='listen'?'S?':'me',lang:command.source,text:event.text,isFinal:event.isFinal,startMs:op.started-this.startedAt+event.startMs,endMs:op.started-this.startedAt+(event.endMs??event.startMs)}
       op.segments.set(segment.id,segment);this.send(op,{type:'segment',id,segment})
       if(event.isFinal&&command.mode==='listen'){
        if(++op.pending>20){this.fail(op);this.cancel(op);return}
        op.chain=op.chain.then(async()=>{
         const translated=await this.translate(op,event.text,'subtitle')
         this.send(op,{type:'segment',id,segment:{...segment,translations:{[op.target]:translated}}})
        }).catch(()=>{this.fail(op);this.cancel(op)}).finally(()=>{op.pending--})
       }
      }})
      if(!op.scope.canCommit()){await op.stt.close();return}
     }
     this.send(op,{type:'ready',id})
    }
   }catch{this.fail(op);this.cancel(op)}
  })
 }
 private async translate(op:Operation,text:string,mode:'subtitle'|'speak'):Promise<string>{
  let result=''
  for await(const delta of new LlmTranslator(browserLlm()).translateStream({text,targetLang:op.target,mode,context:op.context,signal:op.access.abort.signal})){
   if(!op.scope.canCommit())throw new Error('cancelled')
   result+=delta
   if(result.length>24000)throw new Error('output-limit')
  }
  if(!result.trim())throw new Error('empty-translation')
  return result
 }
 private async speech(op:Operation,text:string):Promise<void>{
  const response=await browserLlm().client.audio.speech.create({model:config.tts.openai.model,voice:config.tts.openai.voice,input:text,response_format:'pcm'},{signal:op.access.abort.signal})
  if(!response.body)throw new Error('missing-audio')
  const reader=response.body.getReader();let pending=new Uint8Array(0);let total=0
  try{for(;;){const {done,value}=await reader.read();if(done)break
   total+=value.length;if(total>24_000*2*120)throw new Error('output-limit')
   const bytes=new Uint8Array(pending.length+value.length);bytes.set(pending);bytes.set(value,pending.length)
   const even=bytes.length-bytes.length%2;pending=bytes.slice(even)
   for(let offset=0;offset<even;offset+=4800)this.send(op,{type:'audio',id:op.id,rate:24000,pcm:Buffer.from(bytes.subarray(offset,Math.min(even,offset+4800))).toString('base64')})
  }
  if(pending.length)throw new Error('truncated-pcm')
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 }
 private send(op:Operation,event:Event){if(op.scope.canCommit()&&!op.access.abort.signal.aborted)this.emit(event)}
 private fail(op:Operation){this.send(op,{type:'error',id:op.id,message:'処理を完了できませんでした。接続・APIキー・利用枠を確認して再試行してください。'})}
 private cancel(op:Operation){
  if(this.operations.get(op.id)!==op)return
  this.operations.delete(op.id);op.scope.cancel();op.access.abort.abort();op.cleanup()
  op.realtime?.close();void op.stt?.close().catch(()=>{});op.access.key=''
 }
 close(){for(const op of this.operations.values())this.cancel(op);if(this.meeting.ok)this.epochs.invalidate(this.meeting.token)}
}
