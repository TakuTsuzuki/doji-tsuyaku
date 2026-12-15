import {audioCommand,onAudio} from '../../../preload/windowsAudio'
import {base64ToBytes,bytesToBase64,BrowserBridge} from '../../../preload/browser'
import type {Event,Mode} from '../../../shared/browser/protocol'
import type {Lang} from '../../../shared/types'

/** Two seconds of look-ahead before scheduling; short utterances start when the stream ends. */
export class AudioSession {
 readonly id=crypto.randomUUID()
 private input=`in-${this.id}`
 private output=`out-${this.id}`
 private pending:Uint8Array[]=[]
 private inputBytes=0
 private buffer:Uint8Array[]=[]
 private buffered=0
 private totalAudio=0
 private played=0
 private serverReady=false
 private playerReady=false
 private playing=false
 private serverDone=false
 private stopped=false
 private finishing=false
 private captured=false
 private finishSent=false
 private captureReady=false
 private timer:ReturnType<typeof setTimeout>|undefined
 private offAudio:()=>void
 private offServer:()=>void
 constructor(private bridge:BrowserBridge,private onState:(state:string)=>void,private onError:(message:string)=>void){
  this.offAudio=onAudio(event=>{
   if(this.stopped)return
   try{
   if(event.id===this.input){
    if(event.type==='ready'){this.captureReady=true;this.updateReady()}
    if(event.type==='frame'){
     const bytes=event.pcm as Uint8Array
     if(this.serverReady)this.bridge.send({type:'audio',id:this.id,pcm:bytesToBase64(bytes)})
     else{this.pending.push(bytes);this.inputBytes+=bytes.length;if(this.inputBytes>192000)this.fail('接続準備が間に合いません。再試行してください')}
    }
    if(event.type==='captured'){this.captured=true;this.sendFinish()}
   }
   if(event.id===this.output){
    if(event.type==='ready'){this.playerReady=true;this.pump()}
    if(event.type==='position'){this.played=Number(event.frames)*2;this.onState(Number(event.underruns)>0?'再生中（通信待ちによる途切れを検出）':'再生中')}
    if(event.type==='drained'){this.onState('完了');this.stop(false)}
   }
   if((event.id===this.input||event.id===this.output)&&event.type==='error')this.fail(String(event.message))
   }catch{this.fail('通信が終了したため音声を停止しました')}
  })
  this.offServer=bridge.on(event=>{try{this.receive(event)}catch{this.fail('通信が終了したため音声を停止しました')}})
 }
 start(mode:Mode,source:Lang,target:Lang,context:string,microphone:string,output:string){
  this.onState('接続準備中')
  this.timer=setTimeout(()=>this.fail('音声の開始を確認できませんでした'),20_000)
  // Both audio calls happen inside the click gesture, before network awaits.
  if(mode!=='listen')audioCommand({id:this.output,type:'playback',rate:24000,device:output,prerollMs:50,rePrerollMs:200})
  else this.playerReady=true
  audioCommand({id:this.input,type:'capture',system:mode==='listen',rate:48000,chunk:2400,device:microphone,gain:1})
  this.bridge.send({type:'start',id:this.id,mode,source,target,context})
 }
 finish(){
  if(this.stopped||this.finishing)return
  this.finishing=true;this.onState('最後の音声を送っています')
  if(this.timer)clearTimeout(this.timer)
  this.timer=setTimeout(()=>this.fail('録音の終了を確認できませんでした'),20_000)
  audioCommand({id:this.input,type:'end'})
 }
 private updateReady(){
  if(this.serverReady&&this.captureReady&&!this.finishing){if(this.timer)clearTimeout(this.timer);this.onState('音声を取り込んでいます')}
 }
 private sendFinish(){
  if(!this.captured||!this.serverReady||this.finishSent)return
  this.finishSent=true
  if(this.timer)clearTimeout(this.timer)
  this.timer=setTimeout(()=>this.fail('翻訳の完了を確認できませんでした'),90_000)
  this.bridge.send({type:'finish',id:this.id});this.onState('翻訳・音声の完了を待っています')
 }
 private receive(event:Event){
  if(event.id!==this.id||this.stopped)return
  if(event.type==='ready'){
   this.serverReady=true
   for(const pcm of this.pending)this.bridge.send({type:'audio',id:this.id,pcm:bytesToBase64(pcm)})
   this.pending=[];this.updateReady();this.sendFinish()
  }
  if(event.type==='audio'){
   const pcm=base64ToBytes(event.pcm)
   if(pcm.length%2){this.fail('音声データが不完全です');return}
   this.buffer.push(pcm);this.buffered+=pcm.length;this.totalAudio+=pcm.length
   if(this.totalAudio-this.played>48000*120){this.fail('再生待ちが長すぎるため停止しました');return}
   this.pump()
  }
  if(event.type==='done'){
   this.serverDone=true;if(this.timer)clearTimeout(this.timer)
   if(this.totalAudio===0){this.onState('完了');this.stop(false)}else{this.timer=setTimeout(()=>this.fail('音声の再生完了を確認できませんでした'),150_000);this.pump()}
  }
  if(event.type==='error')this.fail(event.message)
 }
 private pump(){
  if(!this.playerReady||(!this.playing&&this.buffered<96000&&!this.serverDone))return
  this.playing=true
  for(const pcm of this.buffer.splice(0))audioCommand({id:this.output,type:'write',pcm})
  this.buffered=0
  if(this.serverDone)audioCommand({id:this.output,type:'end'})
 }
 private fail(message:string){this.onState('停止中');this.onError(message);this.stop()}
 stop(cancel=true){
  if(this.stopped)return
  this.stopped=true;if(this.timer)clearTimeout(this.timer)
  audioCommand({id:this.input,type:'stop'});audioCommand({id:this.output,type:'stop'})
  this.offAudio();this.offServer();this.pending=[];this.buffer=[]
  if(cancel){try{this.bridge.send({type:'cancel',id:this.id})}catch{}}
 }
}
