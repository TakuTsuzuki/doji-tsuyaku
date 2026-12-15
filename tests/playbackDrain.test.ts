import {it,expect,vi,afterEach} from 'vitest'
import {audioCommand,onAudio,closeAudio} from '../src/preload/windowsAudio'
afterEach(()=>{closeAudio();vi.useRealTimers();vi.unstubAllGlobals()})
it.each(['delivered','stalled','cancelled'])('waits for the device clock and handles %s output',async(outcome)=>{
 vi.useFakeTimers();let deviceTime=0.9;const closed=vi.fn(),nodes:any[]=[];const events:any[]=[]
 vi.stubGlobal('navigator',{mediaDevices:{enumerateDevices:async()=>[],addEventListener(){},removeEventListener(){}}})
 vi.stubGlobal('AudioContext',class{currentTime=1;sampleRate=24000;destination={};baseLatency=.01;outputLatency=.02;sinkId='';resume=async()=>{};close=closed;addEventListener(){};removeEventListener(){};getOutputTimestamp(){return{contextTime:deviceTime,performanceTime:0}}createBuffer(_:number,n:number,rate:number){return{duration:n/rate,getChannelData:()=>new Float32Array(n)}}createBufferSource(){const s={connect(){},start(){},stop(){},onended:null as any,buffer:null};nodes.push(s);return s}})
 const off=onAudio(e=>events.push(e));audioCommand({type:'playback',id:'drain',rate:24000,device:'default',prerollMs:50,rePrerollMs:200});await vi.advanceTimersByTimeAsync(0)
 audioCommand({type:'write',id:'drain',pcm:new Uint8Array(4800)});audioCommand({type:'end',id:'drain'});nodes[0].onended()
 expect(events.some(e=>e.type==='drained')).toBe(false);expect(closed).not.toHaveBeenCalled()
 if(outcome==='delivered'){
  deviceTime=1.151;await vi.advanceTimersByTimeAsync(20)
  expect(events.filter(e=>e.type==='drained')).toHaveLength(1)
 }else{
  if(outcome==='cancelled')audioCommand({type:'stop',id:'drain'})
  await vi.advanceTimersByTimeAsync(2100)
  expect(events.some(e=>e.type==='drained')).toBe(false)
  expect(events.filter(e=>e.type==='error')).toHaveLength(outcome==='stalled'?1:0)
 }
 expect(closed).toHaveBeenCalledTimes(1);off()
})
