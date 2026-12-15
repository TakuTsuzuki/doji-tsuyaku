import {useEffect,useRef,useState} from 'react'
import {TranscriptPane} from '../components/TranscriptPane'
import {DEFAULT_TRANSCRIPT_DISPLAY,type Lang,type TranscriptSegment} from '../../../shared/types'
import {LANGUAGES,type Mode,type Event} from '../../../shared/browser/protocol'
import {upsertTranscriptSegment} from '../../../shared/transcriptTimeline'
import {BrowserBridge} from '../../../preload/browser'
import {audioCommand,onAudio,closeAudio} from '../../../preload/windowsAudio'
import {AudioSession} from './audio'
import {ExtensionLink,EXTENSION_OUTPUT,type ExtensionStatus} from './extension'
import {saveMeeting,meetings,deleteMeeting,download,type Meeting} from './storage'
const names:Record<string,string>={ja:'日本語',en:'English',zh:'中文',de:'Deutsch',ko:'한국어'}
const LOGIN_MESSAGES:Record<string,string>={
 'access-denied':'利用キーが違います。',
 'service-ended':'このサービスの提供期間は終了しました。',
 'invalid-key':'OpenAI APIキーの形式が違います。「sk-」で始まるキーを貼り付けてください。',
 'key-rejected':'OpenAIがこのAPIキーを受け付けませんでした。キーが有効か、削除されていないかを確認してください。',
 'capacity':'ただいま混み合っています。しばらくしてから再試行してください。',
 'client-capacity':'この端末からの接続が多すぎます。使っていないタブで「切断」してから再試行してください。',
 'rate-limit':'試行が多すぎます。1分ほど待ってから再試行してください。',
 'provider-unreachable':'OpenAIに接続できませんでした。時間をおいて再試行してください。',
}
/** Output side of a virtual mic: NinjaMic (Mac) or VB-CABLE (Windows). Sending translated voice there must mute the raw-voice relay. */
const VIRTUAL_OUTPUT=/CABLE Input|NinjaMic/i
const VIRTUAL_DEVICE=/CABLE|NinjaMic/i
const MINUTES_MAX_SEGMENTS=1000,MINUTES_MAX_CHARS=12000
const fresh=():Meeting=>({id:crypto.randomUUID(),date:Date.now(),segments:[],minutes:''})
export function App(){
 const relayId=useRef<string|null>(null)
 const [relayConnected,setRelayConnected]=useState(false)
 const extension=useRef<ExtensionLink|null>(null)
 const [extensionStatus,setExtensionStatus]=useState<ExtensionStatus>({present:false,meetTabs:0,micHooked:false})
 const outputRef=useRef('default')
 // Raw voice to the meeting: the VB-CABLE/NinjaMic relay and/or the Meet extension. Released on every end path.
 const muteRelay=(muted:boolean)=>{if(relayId.current)audioCommand({id:relayId.current,type:'mute',muted});if(!muted||outputRef.current===EXTENSION_OUTPUT)extension.current?.duck(muted)}
 const [saveState,setSaveState]=useState(''),[logoutFailed,setLogoutFailed]=useState(false)
 const [connected,setConnected]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [inviteRequired,setInviteRequired]=useState(false),[invite,setInvite]=useState(''),[apiKey,setApiKey]=useState(''),[expiry,setExpiry]=useState<number|null>(null)
 const [source,setSource]=useState<Lang>('ja'),[target,setTarget]=useState<Lang>('en'),[context,setContext]=useState('')
 const [microphone,setMicrophone]=useState(''),[output,setOutput]=useState('default'),[devices,setDevices]=useState<MediaDeviceInfo[]>([])
 const [meeting,setMeeting]=useState<Meeting>(fresh),[history,setHistory]=useState<Meeting[]>([]),[display,setDisplay]=useState(DEFAULT_TRANSCRIPT_DISPLAY)
 const [audioState,setAudioState]=useState('停止中'),[listenState,setListenState]=useState('停止中'),[mode,setMode]=useState<Mode|null>(null),[listening,setListening]=useState(false)
 const [writing,setWriting]=useState(''),[draft,setDraft]=useState(''),[textBusy,setTextBusy]=useState(false)
 const bridge=useRef<BrowserBridge|null>(null),audio=useRef<AudioSession|null>(null),listen=useRef<AudioSession|null>(null)
 const textJob=useRef<{id:string;kind:'write'|'minutes';meetingId:string}|null>(null)
 const currentMeeting=useRef(meeting);currentMeeting.current=meeting
 outputRef.current=output
 const segment=(value:TranscriptSegment)=>setMeeting(old=>({...old,segments:upsertTranscriptSegment(old.segments,value)}))
 const stopAll=()=>{muteRelay(false);audio.current?.stop();listen.current?.stop();audio.current=null;listen.current=null;closeAudio();setMode(null);setListening(false);setAudioState('停止中');setListenState('停止中');relayId.current=null;setRelayConnected(false)}
 const failed=(message:string)=>{setError(message)}
 const receive=(event:Event)=>{
  if(event.type==='segment'&&(event.id===audio.current?.id||event.id===listen.current?.id))segment(event.segment)
  if(event.type==='audio'&&event.id===audio.current?.id&&outputRef.current===EXTENSION_OUTPUT)extension.current?.pcm(event.pcm)
  const job=textJob.current
  if(event.id===job?.id){
   if(event.type==='text'){
    if(job.kind==='minutes')setMeeting(old=>old.id===job.meetingId?{...old,minutes:event.text}:old)
    else setDraft(event.text)
   }
   if(event.type==='done'||event.type==='error'){textJob.current=null;setTextBusy(false)}
  }
  if(event.type==='error')setError(event.message)
 }
 const connect=async()=>{
  bridge.current?.close()
  const next=new BrowserBridge(()=>{setConnected(false);stopAll();setTextBusy(false);textJob.current=null;setError('接続が終了しました。再接続してください。')})
  bridge.current=next;next.on(receive)
  await next.connect();setConnected(true);setError('')
 }
 useEffect(()=>{
  const link=new ExtensionLink();extension.current=link
  const offExtension=link.on(setExtensionStatus)
  void fetch('/api/config').then(r=>r.ok?r.json():null).then(c=>{if(c)setInviteRequired(!!c.inviteRequired)}).catch(()=>{})
  void meetings().then(setHistory).catch(()=>setError('履歴を読み込めません。ブラウザの保存設定を確認してください。'))
  const off=onAudio(event=>{if(event.id===relayId.current){if(event.type==='ready')setRelayConnected(true);if(event.type==='error'){relayId.current=null;setRelayConnected(false);setError(String(event.message))}}if(event.type==='devices')setDevices(event.devices as MediaDeviceInfo[]);if(event.type==='error'&&String(event.id).startsWith('devices'))setError(String(event.message))})
  const persist=()=>{const latest=currentMeeting.current;if(latest.segments.length||latest.minutes)void saveMeeting(latest).catch(()=>setError('履歴を保存できません。書き出してください。'))}
  const hidden=()=>{if(document.visibilityState==='hidden')persist()}
  document.addEventListener('visibilitychange',hidden)
  const unloading=()=>{persist();audio.current?.stop();listen.current?.stop();closeAudio();bridge.current?.close()}
  window.addEventListener('pagehide',unloading)
  return()=>{off();offExtension();link.duck(false);link.close();document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',unloading);unloading()}
 },[])
 useEffect(()=>{
  if(!meeting.segments.length&&!meeting.minutes)return
  let current=true
  setSaveState('保存中')
  // Live captions update many times per second; save the latest state at most every 800 ms. pagehide/visibility still save immediately.
  const timer=setTimeout(()=>{void saveMeeting(meeting).then(()=>meetings()).then(values=>{if(current){setHistory(values);setSaveState('このブラウザに保存済み')}}).catch(()=>{if(current){setSaveState('保存失敗');setError('履歴を保存できません。書き出して内容を保全してください。')}})},800)
  return()=>{current=false;clearTimeout(timer)}
 },[meeting])
 // While voice is flowing to a meeting (or interpretation runs), closing the tab silences the other side; ask first.
 useEffect(()=>{
  if(!relayConnected&&!mode&&!listening)return
  const confirmLeave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''}
  window.addEventListener('beforeunload',confirmLeave)
  return()=>window.removeEventListener('beforeunload',confirmLeave)
 },[relayConnected,mode,listening])
 const login=async(event:React.FormEvent)=>{
  event.preventDefault();setBusy(true);setError('')
  try{
   const response=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({invite,apiKey})})
   if(!response.ok){const code=await response.json().then(b=>String(b?.error??''),()=>'');throw new Error(LOGIN_MESSAGES[code]??'接続できませんでした。入力内容を確認して再試行してください。')}
   const data=await response.json();setExpiry(data.expiresAt);setApiKey('');setInvite('');await connect()
  }catch(e){setError(e instanceof Error?e.message:'接続できません')}finally{setBusy(false)}
 }
 const reconnect=async()=>{setBusy(true);try{const response=await fetch('/api/session');if(!response.ok)throw new Error('接続が切れています。もう一度APIキーを入力してください');setExpiry((await response.json()).expiresAt);await connect()}catch(e){setError(String(e instanceof Error?e.message:e))}finally{setBusy(false)}}
 const start=(selected:Mode)=>{
  if(!bridge.current||source===target)return
  setError('')
  const isListen=selected==='listen'
  const finished=(state:string)=>{
   if(isListen)setListenState(state);else setAudioState(state)
   if(state==='完了'){if(isListen){listen.current=null;setListening(false)}else{audio.current=null;setMode(null);muteRelay(false)}}
  }
  const session=new AudioSession(bridge.current,finished,message=>{failed(message);if(isListen){listen.current=null;setListening(false)}else{audio.current=null;setMode(null);muteRelay(false)}})
  if(isListen){listen.current=session;setListening(true)}else{audio.current=session;setMode(selected);if(VIRTUAL_OUTPUT.test(output)||output===EXTENSION_OUTPUT)muteRelay(true)}
  try{session.start(selected,isListen?target:source,isListen?source:target,context,microphone,output===EXTENSION_OUTPUT?'default':output)}catch(e){session.stop();muteRelay(false);failed(String(e));if(isListen)setListening(false);else setMode(null)}
 }
 const text=async(kind:'write'|'minutes')=>{
  if(!bridge.current)return
  const finals=meeting.segments.filter(s=>s.isFinal)
  if(kind==='minutes'&&(finals.length>MINUTES_MAX_SEGMENTS||finals.some(s=>s.text.length>MINUTES_MAX_CHARS))){setError(`議事録を作れるのは確定発言${MINUTES_MAX_SEGMENTS}件・1発言${MINUTES_MAX_CHARS}字までです。発言ログを書き出してください。`);return}
  setError('');setTextBusy(true)
  const id=crypto.randomUUID();textJob.current={id,kind,meetingId:meeting.id}
  try{bridge.current.send(kind==='write'?{type:'write',id,text:writing,target,context}:{type:'minutes',id,segments:finals,target:source})}catch(e){setError(String(e));textJob.current=null;setTextBusy(false)}
 }
 const cancelText=()=>{const job=textJob.current;textJob.current=null;setTextBusy(false);if(job){try{bridge.current?.send({type:'cancel',id:job.id})}catch{}}}
 const switchMeeting=async(next:Meeting)=>{if(mode||listening||textBusy)return;try{if(meeting.segments.length||meeting.minutes)await saveMeeting(meeting);setMeeting(next)}catch{setError('保存できないため会議を切り替えませんでした。書き出してください。')}}
 const logout=async()=>{
  stopAll();cancelText();bridge.current?.close();bridge.current=null;setConnected(false)
  try{const response=await fetch('/api/session',{method:'DELETE'});if(!response.ok)throw new Error('logout-failed');setExpiry(null);setLogoutFailed(false);setError('')}
  catch{setLogoutFailed(true);setError('サーバーの接続を失効できませんでした。「切断を再試行」を押してください。')}
 }

 return <div className="browser-app">
  <header className="browser-header"><div><h1>同時通訳</h1><p>日・英・中・独・韓のオンライン通訳</p></div><span role="status">{connected?'接続中':'未接続'}{expiry&&` ・接続期限 ${new Date(expiry).toLocaleString()}`}</span>{(connected||logoutFailed)&&<button onClick={()=>void logout()}>{logoutFailed?'切断を再試行':'切断'}</button>}</header>
  {error&&<div className="browser-error" role="alert">{error}<button onClick={()=>setError('')}>閉じる</button></div>}
  {!connected&&<form className="browser-login" onSubmit={login}><h2>はじめる</h2><p>ご自身のOpenAI APIキーを入力すると、すぐに通訳を使えます。会員登録は不要です。API利用料はOpenAIからご自身のアカウントへ直接請求されます。</p><p>APIキーは<a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">OpenAIのAPIキーの画面</a>で「Create new secret key」から作れます（支払い方法の登録が必要です）。</p><p>APIキーはこのサイトのサーバーへ送り、接続中のみメモリに保持します。音声・本文は処理のためサーバー経由でOpenAIへ送ります。サーバーには録音・会議本文を保存しません。</p>{inviteRequired&&<label>利用キー<input type="password" required value={invite} onChange={e=>setInvite(e.target.value)} autoComplete="off"/></label>}<label>OpenAI APIキー<input type="password" required value={apiKey} onChange={e=>setApiKey(e.target.value)} autoComplete="off"/></label><button disabled={busy}>{busy?'接続中…':'接続する'}</button><button type="button" disabled={busy} onClick={()=>void reconnect()}>既存の接続を復元</button></form>}
  <div className="browser-controls"><label>自分の言語<select disabled={!!mode||listening} value={source} onChange={e=>setSource(e.target.value as Lang)}>{LANGUAGES.map(l=><option key={l} value={l}>{names[l]}</option>)}</select></label><label>相手の言語<select disabled={!!mode||listening} value={target} onChange={e=>setTarget(e.target.value as Lang)}>{LANGUAGES.map(l=><option key={l} value={l}>{names[l]}</option>)}</select></label><label>文脈・用語<input maxLength={4000} value={context} onChange={e=>setContext(e.target.value)} placeholder="会議の背景や専門用語"/></label></div>
  <details className="browser-devices"><summary>マイクと訳声の出力先（会議アプリの相手に訳声を届ける）</summary><p>自分で聞くだけなら設定は不要です。Teams・Zoomなどの相手に訳声を届けるときだけ、仮想マイクを一度導入します（Chrome・Edgeが必要）。Mac（Apple Silicon）はNinjaMic、WindowsはVB-CABLEです。導入中は音が途切れるので会議の前に済ませてください。</p><p>導入後は「訳声の出力」を「NinjaMic 16ch」または「CABLE Input」にし、会議アプリのマイクを同じ仮想デバイス（「NinjaMic 16ch」または「CABLE Output」）にします。自分の声も届くよう「既定の物理マイクを会議へ転送」を押してください。通訳中は原音を自動でミュートします。このタブを閉じると相手には無音になります。</p><button disabled={!!mode||listening} onClick={()=>audioCommand({id:`devices-${crypto.randomUUID()}`,type:'authorize'})}>マイクを許可してデバイスを確認</button><button disabled={!!mode} onClick={()=>{if(relayId.current){audioCommand({id:relayId.current,type:'stop'});relayId.current=null;setRelayConnected(false)}else{const id=`relay-${crypto.randomUUID()}`;relayId.current=id;setMicrophone('');audioCommand({id,type:'relay'})}}}>{relayConnected?'通常の声の転送を切断':'既定の物理マイクを会議へ転送'}</button><label>入力<select disabled={!!mode||relayConnected} value={microphone} onChange={e=>setMicrophone(e.target.value)}><option value="">既定の物理マイク</option>{devices.filter(d=>d.kind==='audioinput'&&d.label&&!VIRTUAL_DEVICE.test(d.label)&&!['default','communications'].includes(d.deviceId)).map(d=><option key={d.deviceId} value={d.label}>{d.label}</option>)}</select></label><label>訳声の出力<select disabled={!!mode} value={output} onChange={e=>setOutput(e.target.value)}><option value="default">既定出力（自分で聞く）</option>{extensionStatus.present&&<option value={EXTENSION_OUTPUT}>Google Meet（拡張機能）＋自分で聞く</option>}{devices.filter(d=>d.kind==='audiooutput'&&d.label&&!['default','communications'].includes(d.deviceId)).map(d=><option key={d.deviceId} value={d.label}>{d.label}</option>)}</select></label>{extensionStatus.present&&<p role="status">Meet連携: {extensionStatus.micHooked?'Meetのマイクに接続済み（通訳中は原音を下げて訳声を流します）':extensionStatus.meetTabs?'Meetを開いています。Meetで参加するとマイクに接続します':'Meetのタブがありません。Meetを開いてから参加してください'}</p>}</details>
  <div className="browser-actions"><button disabled={!connected||listening||source===target} onClick={()=>start('listen')}>相手の字幕を開始</button><button disabled={!listening} onClick={()=>listen.current?.finish()}>字幕を終了</button><span role="status">{listenState}</span><button disabled={!connected||!!mode||source===target} onClick={()=>start('consecutive')}>逐次通訳：話す</button><button disabled={!mode} onClick={()=>audio.current?.finish()}>話し終わって送信</button><button disabled={!connected||!!mode||source===target} onClick={()=>start('simul')}>同時通訳を開始</button><button disabled={!mode&&!listening} onClick={stopAll}>取消・音声停止</button><span role="status">{audioState}</span></div>
  <p className="browser-hint">字幕は会議のブラウザタブを「音声も共有」で選択してください。画面共有終了・タブを閉じる・スリープで処理が止まります。会議中はこのタブを保持してください。</p>
  <main className="browser-grid"><aside className="browser-history"><h2>会議履歴</h2><span role="status">{saveState}</span><p>このブラウザに保存します。共有PCでは利用後に削除してください。</p><button disabled={!!mode||listening||textBusy} onClick={()=>void switchMeeting(fresh())}>新しい会議</button>{history.map(item=><div key={item.id}><button disabled={!!mode||listening||textBusy} onClick={()=>void switchMeeting(item)}>{new Date(item.date).toLocaleString()}<small>{item.segments.length}件</small></button><button aria-label="履歴を削除" disabled={!!mode||listening||textBusy} onClick={()=>{if(confirm('この会議履歴を削除しますか？'))void deleteMeeting(item.id).then(()=>{if(meeting.id===item.id)setMeeting(fresh());return meetings()}).then(setHistory).catch(()=>setError('削除できませんでした'))}}>削除</button></div>)}</aside>
  <TranscriptPane segments={meeting.segments} meetingLang={target} myLang={source} listening={listening||!!mode} display={display} onDisplayChange={setDisplay} onPaneMenu={()=>download('transcript.txt',meeting.segments.map(s=>`${s.speaker}: ${s.text}\n${Object.values(s.translations??{}).join('\n')}`).join('\n\n'))}/>
  <section className="browser-minutes"><h2>議事録</h2><button disabled={!connected||textBusy||!meeting.segments.some(s=>s.isFinal)} onClick={()=>void text('minutes')}>議事録を作成</button><button disabled={!meeting.minutes} onClick={()=>download('minutes.md',meeting.minutes)}>書き出す</button><pre>{meeting.minutes||'確定した発言ログから議事録を作成します。'}</pre></section></main>
  <section className="browser-writing"><h2>ライティング</h2><textarea aria-label="翻訳・整形する文章" maxLength={12000} value={writing} onChange={e=>setWriting(e.target.value)} placeholder="相手の言語に整える文章を入力"/><button disabled={!connected||textBusy||!writing.trim()} onClick={()=>void text('write')}>翻訳・整形</button><button disabled={!textBusy} onClick={cancelText}>生成を取消</button><pre aria-live="polite">{draft}</pre><button disabled={!draft} onClick={()=>download('writing.txt',draft)}>書き出す</button></section>
 </div>
}
