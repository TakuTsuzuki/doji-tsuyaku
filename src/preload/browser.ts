import type {Command,Event} from '../shared/browser/protocol'
export class BrowserBridge {
 private socket:WebSocket|null=null
 private listeners=new Set<(event:Event)=>void>()
 constructor(private disconnected:()=>void){}
 async connect():Promise<void>{
  const socket=new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/api/socket`)
  this.socket=socket
  await new Promise<void>((resolve,reject)=>{
   const timer=setTimeout(()=>{socket.close();reject(new Error('接続がタイムアウトしました'))},10_000)
   socket.onopen=()=>{clearTimeout(timer);resolve()}
   socket.onerror=()=>{clearTimeout(timer);reject(new Error('接続できません'))}
   socket.onclose=()=>{clearTimeout(timer);reject(new Error('接続が終了しました'));if(this.socket===socket)this.disconnected()}
   socket.onmessage=event=>{const value=JSON.parse(event.data) as Event;for(const listener of this.listeners)listener(value)}
  })
 }
 send(command:Command):void {
  if(this.socket?.readyState!==WebSocket.OPEN)throw new Error('接続が終了しました。再接続してください')
  if(this.socket.bufferedAmount>256000){this.socket.close();throw new Error('通信が追いつかないため停止しました')}
  this.socket.send(JSON.stringify(command))
 }
 on(listener:(event:Event)=>void):()=>void{this.listeners.add(listener);return()=>{this.listeners.delete(listener)}}
 close(){const socket=this.socket;this.socket=null;socket?.close();this.listeners.clear()}
}
export const bytesToBase64=(bytes:Uint8Array):string=>{let value='';for(const byte of bytes)value+=String.fromCharCode(byte);return btoa(value)}
export const base64ToBytes=(value:string):Uint8Array=>Uint8Array.from(atob(value),c=>c.charCodeAt(0))
