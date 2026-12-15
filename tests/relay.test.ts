import {it,expect,vi,afterEach} from 'vitest'
import {audioCommand,onAudio,closeAudio} from '../src/preload/windowsAudio'
afterEach(()=>{closeAudio();vi.unstubAllGlobals()})
it('retains mute while permission is pending and applies it before connecting raw mic',async()=>{
 let allow!:(stream:unknown)=>void
 const gain={gain:{value:1},connect:vi.fn().mockReturnThis()}
 const track={label:'Physical microphone',stop:vi.fn()}
 const stream={getAudioTracks:()=>[track],getTracks:()=>[track]}
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:()=>new Promise(r=>allow=r),enumerateDevices:async()=>[{kind:'audiooutput',label:'CABLE Input',deviceId:'cable'}],addEventListener:vi.fn(),removeEventListener:vi.fn()}})
 vi.stubGlobal('AudioContext',class{sinkId='cable';destination={};setSinkId=async()=>{};resume=async()=>{};close=async()=>{};addEventListener(){};removeEventListener(){};createGain(){return gain}createMediaStreamSource(){return {connect:()=>{expect(gain.gain.value).toBe(0);return gain}}}})
 const events:any[]=[];const off=onAudio(e=>events.push(e))
 audioCommand({type:'relay',id:'relay-test'});audioCommand({type:'mute',id:'relay-test',muted:true})
 allow(stream)
 await vi.waitFor(()=>expect(events.some(e=>e.type==='ready')).toBe(true))
 expect(gain.gain.value).toBe(0)
 audioCommand({type:'mute',id:'relay-test',muted:false});expect(gain.gain.value).toBe(1);off()
})
