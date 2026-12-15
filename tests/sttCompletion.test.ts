import {describe,it,expect,vi} from 'vitest'
import {EventEmitter} from 'node:events'
import {OpenAiRealtimeSttSession,buildTranscriptionSessionUpdate} from '../src/main/pipeline/stt/openaiSpeech'
class Socket extends EventEmitter{readyState=1;messages:any[]=[];send(data:string){this.messages.push(JSON.parse(data))}close(){} }
function fixture(model = 'test'){const ws=new Socket(),events:any[]=[],errors:any[]=[];const session=new OpenAiRealtimeSttSession(ws as any,{language:'en',sampleRate:16000,onEvent:e=>events.push(e),onError:e=>errors.push(e)},buildTranscriptionSessionUpdate(model,'en'),()=>{},()=>{},1000);ws.emit('open');const emit=(event:any)=>ws.emit('message',JSON.stringify(event));emit({type:'session.updated'});session.sendAudio(Buffer.alloc(1600));return{ws,session,emit,events,errors}}
describe('terminal STT barrier',()=>{
 it('waits for every committed item even when terminal text arrives first',async()=>{const f=fixture();f.emit({type:'input_audio_buffer.committed',item_id:'older'});let done=false;const final=f.session.flush().then(()=>{done=true});expect(f.ws.messages.at(-1).type).toBe('session.update');f.emit({type:'session.updated'});expect(f.ws.messages.at(-1).type).toBe('input_audio_buffer.commit');f.emit({type:'input_audio_buffer.committed',item_id:'last'});f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'last',transcript:'last'});await Promise.resolve();expect(done).toBe(false);f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'older',transcript:'older'});await final;expect(f.events.map(e=>e.text)).toEqual(['last','older']);await f.session.close()})
 it('handles a correlated empty terminal commit without losing pending VAD text',async()=>{const f=fixture();f.emit({type:'input_audio_buffer.committed',item_id:'older'});let done=false;const final=f.session.flush().then(()=>{done=true});f.emit({type:'session.updated'});const eventId=f.ws.messages.at(-1).event_id;f.emit({type:'error',error:{code:'input_audio_buffer_commit_empty',event_id:eventId,message:'empty'}});await Promise.resolve();expect(done).toBe(false);f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'older',transcript:'retained'});await final;expect(f.errors).toEqual([]);await f.session.close()})
 it('does not hide an uncorrelated provider error',async()=>{const f=fixture();const final=f.session.flush();const rejected=expect(final).rejects.toThrow();f.emit({type:'error',error:{code:'input_audio_buffer_commit_empty',event_id:'other',message:'bad'}});await rejected;expect(f.errors).toHaveLength(1);await f.session.close()})
})

describe('shared microphone live transcription', () => {
 const tone = Buffer.alloc(1600, 0x11) // 50 ms at 16 kHz
 const commits = (ws: Socket) => ws.messages.filter(m => m.type === 'input_audio_buffer.commit')
 it('keeps streaming for two minutes without silence and waits for the last out-of-order final', async () => {
  const { ws, session, emit, events, errors } = fixture('gpt-live-transcribe')
  expect(ws.messages[0].session.audio.input).toMatchObject({ turn_detection: null, transcription: { model: 'gpt-live-transcribe', language: 'en' } })
  // The fixture has sent a 50 ms frame. Each commit leaves the same socket writable.
  for (let i = 1; i < 2400; i++) {
   session.sendAudio(tone)
   if (i === 20) {
    emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: '0', delta: 'Initial.' })
    expect(events[0]).toMatchObject({ isFinal: false, text: 'Initial.' })
    expect(commits(ws)).toHaveLength(0)
   }
   if ((i + 1) % 400 === 0 && i < 2399) emit({ type: 'input_audio_buffer.committed', item_id: String(Math.floor(i / 400)) })
  }
  expect(ws.messages.filter(m => m.type === 'input_audio_buffer.append')).toHaveLength(2400)
  expect(new Set(commits(ws).map(m => m.event_id)).size).toBe(6)
  let done = false
  const waiting = session.flush().then(() => { done = true })
  expect(commits(ws)).toHaveLength(6)
  for (const id of ['4', '2', '0', '3', '1']) emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: id })
  await Promise.resolve()
  expect(done).toBe(false)
  emit({ type: 'input_audio_buffer.committed', item_id: '5' })
  await Promise.resolve()
  expect(done).toBe(false)
  emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: '5', transcript: 'last' })
  await waiting
  expect(events[3].utteranceId).toBe(events[0].utteranceId)
  expect(events.slice(1).map(e => e.startMs)).toEqual([80000, 40000, 0, 60000, 20000, 100000])
  expect(errors).toEqual([])
  await session.close()
 })

 it('commits at a pause, sends the remaining speech on stop and drains both items', async () => {
  const { ws, session, emit, events } = fixture('gpt-live-transcribe')
  for (let i = 0; i < 10; i++) session.sendAudio(tone)
  for (let i = 0; i < 11; i++) session.sendAudio(Buffer.alloc(1600))
  expect(commits(ws)).toHaveLength(1)
  session.sendAudio(tone)
  session.sendAudio(tone)
  const waiting = session.flush()
  expect(commits(ws)).toHaveLength(2)
  for (const id of ['first', 'last']) emit({ type: 'input_audio_buffer.committed', item_id: id })
  for (const id of ['last', 'first']) emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: id })
  await waiting
  expect(events.map(e => e.startMs)).toEqual([1100, 0])
  await session.close()
 })
})
