import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import type { Lang } from '../../../shared/types'
import { LANGUAGES } from '../../../shared/browser/protocol'
import type { Profile, RoomCommand, RoomEvent, RoomState } from '../../../shared/browser/rooms'
import { RoomAudio } from './roomAudio'
import { roomCopy } from './roomCopy'
import { download } from './storage'
import './room.css'

const names: Record<string, string> = { ja: '日本語', en: 'English', de: 'Deutsch', zh: '中文', ko: '한국어' }
const initialLanguage = (): Lang => { const lang = navigator.language.slice(0, 2); return LANGUAGES.includes(lang as never) ? lang as Lang : 'en' }
async function request(path: string, body?: unknown) {
 const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
 const data = await response.json()
 if (!response.ok) throw new Error(data.error || 'request-failed')
 return data
}
export function RoomApp() {
 const [profile, setProfile] = useState<Profile>({ name: '', spoken: initialLanguage(), reading: initialLanguage() })
 const [invite] = useState(() => new URLSearchParams(location.hash.slice(1)).get('room') ?? '')
 const [key, setKey] = useState(''), [accessKey, setAccessKey] = useState(''), [inviteRequired, setInviteRequired] = useState(false)
 const [room, setRoom] = useState<RoomState | null>(null), [online, setOnline] = useState(false), [busy, setBusy] = useState(false)
 const [error, setError] = useState(''), [ended, setEnded] = useState(false), [mic, setMic] = useState<'off' | 'starting' | 'on' | 'finishing'>('off')
 const [hearing, setHearing] = useState(false), [copied, setCopied] = useState(false)
 const socket = useRef<WebSocket | null>(null), audio = useRef<RoomAudio | null>(null), canvas = useRef<HTMLCanvasElement>(null)
 const log = useRef<HTMLDivElement>(null)
 const [following, setFollowing] = useState(true)
 const [showOriginal, setShowOriginal] = useState(true)
 const [panel, setPanel] = useState(false)
 const c = roomCopy[profile.reading === 'ja' || profile.reading === 'de' ? profile.reading : 'en']
 const self = room?.participants.find(p => p.id === room.self)
 const url = room?.invite ? `${location.origin}/#room=${room.invite}` : ''
 const send = (command: RoomCommand) => {
  const ws = socket.current
  if (ws?.readyState !== WebSocket.OPEN) throw new Error('disconnected')
  if (ws.bufferedAmount > 192000) { ws.close(); throw new Error('disconnected') }
  ws.send(JSON.stringify(command))
 }
 const act = (command: RoomCommand) => { try { send(command) } catch { setError('disconnected') } }
 const connect = () => {
  const old = socket.current; socket.current = null; old?.close(); audio.current?.close()
  setHearing(false); setMic('off'); setError(''); setEnded(false)
  const next = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/room-socket`)
  socket.current = next
  const sounds = new RoomAudio(send, code => { setError(code); setMic('off') }); audio.current = sounds
  const timeout = setTimeout(() => next.close(), 10000)
  next.onopen = () => { clearTimeout(timeout); if (socket.current === next) setOnline(true) }
  next.onmessage = event => {
   if (socket.current !== next) return
   try {
    const message = JSON.parse(event.data) as RoomEvent
    if (message.type === 'state') { setRoom(message.state); const me = message.state.participants.find(p => p.id === message.state.self); if (me) setProfile({ name: me.name, spoken: me.spoken, reading: me.reading }) }
    if (message.type === 'segment') setRoom(old => {
     if (!old) return old
     const segments = [...old.segments]
     const index = segments.findIndex(s => s.id === message.segment.id)
     if (index >= 0) segments[index] = message.segment
     else segments.push(message.segment)
     segments.sort((a, b) => a.at - b.at)
     if (segments.length > 200) segments.shift()
     return { ...old, segments }
    })
    if (message.type === 'ready') { sounds.serverReady(); setMic(old => old === 'finishing' ? old : 'on') }
    if (message.type === 'stopped') { sounds.stop(false); setMic('off') }
    if (message.type === 'voice') sounds.voice(message.participantId, message.pcm)
    if (message.type === 'error') { setError(message.message); sounds.stop(); setMic('off') }
    if (message.type === 'ended') { setEnded(true); setOnline(false); setMic('off'); setHearing(false); sounds.close(); socket.current = null; next.close() }
   } catch { sounds.stop(); setMic('off'); setError('operation-failed') }
  }
  next.onclose = () => { clearTimeout(timeout); if (socket.current !== next) return; sounds.close(); setMic('off'); setHearing(false); setOnline(false); setError('disconnected') }
  next.onerror = () => { if (socket.current === next) setError('disconnected') }
 }
 useEffect(() => {
  void request('/api/config').then(config => setInviteRequired(!!config.inviteRequired)).catch(() => setError('disconnected'))
  const unload = () => { const ws = socket.current; socket.current = null; audio.current?.close(); ws?.close() }
  window.addEventListener('pagehide', unload)
  return () => { window.removeEventListener('pagehide', unload); unload() }
 }, [])
 useEffect(() => { if (canvas.current && url) void QRCode.toCanvas(canvas.current, url, { width: 200, margin: 4, errorCorrectionLevel: 'M' }).catch(() => setError('qr-failed')) }, [url, room?.self])
 useEffect(() => {
  if (!online) return
  const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
  window.addEventListener('beforeunload', prevent)
  return () => window.removeEventListener('beforeunload', prevent)
 }, [online])
 const enter = async (event: React.FormEvent) => {
  event.preventDefault(); setBusy(true); setError('')
  try {
   if (invite) await request('/api/rooms/join', { invite, profile })
   else { await request('/api/session', { apiKey: key, invite: accessKey }); setKey(''); setAccessKey(''); await request('/api/rooms', { profile }) }
   connect()
  } catch (e) { setError(e instanceof Error ? e.message : 'request-failed') } finally { setBusy(false) }
 }
 const resume = async () => {
  setBusy(true); setError('')
  try { await request('/api/room'); connect() } catch (e) { setError(e instanceof Error ? e.message : 'request-failed') } finally { setBusy(false) }
 }
 const change = (next: Profile) => { if (room && online) act({ type: 'profile', profile: next }); else setProfile(next) }
 const errorText = error === 'disconnected' ? c.offline : error === 'microphone-denied' ? c.denied : error === 'host-offline' ? c.hostOffline : error === 'room-unavailable' ? c.ended : c.error
 const messages: Record<string, string> = {
  'key-rejected': profile.reading === 'ja' ? 'APIキーが拒否されました。OpenAIで有効なキーを確認してください。' : profile.reading === 'de' ? 'API-Schlüssel abgelehnt. Prüfen Sie den Schlüssel bei OpenAI.' : 'API key rejected. Check that your OpenAI key is active.',
  'invalid-key': profile.reading === 'ja' ? '「sk-」で始まるOpenAI APIキーを入力してください。' : profile.reading === 'de' ? 'Geben Sie einen OpenAI API-Schlüssel ein, der mit sk- beginnt.' : 'Enter an OpenAI API key starting with sk-.',
  'already-in-room': profile.reading === 'ja' ? '参加中の会議があります。「現在の会議へ戻る」から退出して再試行してください。' : profile.reading === 'de' ? 'Sie sind bereits in einem Meeting. Setzen Sie es fort und verlassen Sie es zuerst.' : 'You are already in a meeting. Resume it and leave before joining another.',
  'room-full': profile.reading === 'ja' ? '参加者の上限に達しました。ホストに不要な参加者を退出させてもらってください。' : profile.reading === 'de' ? 'Das Meeting ist voll. Bitten Sie den Gastgeber, nicht benötigte Teilnehmer zu entfernen.' : 'The meeting is full. Ask the host to remove unused participants.',
  'provider-unreachable': profile.reading === 'ja' ? 'OpenAIに接続できません。しばらくしてから再試行してください。' : profile.reading === 'de' ? 'OpenAI ist nicht erreichbar. Versuchen Sie es später erneut.' : 'Cannot reach OpenAI. Try again shortly.',
 }
 const previousTurns = useRef<RoomState['segments']>([])
 const pending = self?.host ? room?.participants.filter(p => !p.approved).length : 0
 useLayoutEffect(() => {
  const el = log.current
  if (!el || !room || !el.clientHeight) return
  const previous = previousTurns.current
  previousTurns.current = room.segments
  if (!following) return

  // A late translation is inserted above its original. Following the very end
  // of a screenful of source text would hide the entire new translation.
  if (previous !== room.segments) {
   const translated = new Set(previous.filter(s => s.translations[profile.reading]).map(s => s.id))
   const last = room.segments.length - 1
   const first = previous.length ? 0 : Math.max(0, last)
   for (let i = last; i >= first; i--) {
    const segment = room.segments[i]
    if (!segment.translations[profile.reading] || translated.has(segment.id)) continue
    const row = el.children[i]
    if (row.clientHeight > el.clientHeight) {
     el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top
     setFollowing(false)
     return
    }
   }
  }
  el.scrollTop = el.scrollHeight
 }, [following, room?.segments, profile.reading, showOriginal, panel])
 useLayoutEffect(() => {
  const el = log.current
  if (!el || !following) return
  const observer = new ResizeObserver(() => { el.scrollTop = el.scrollHeight })
  observer.observe(el)
  return () => observer.disconnect()
 }, [following, room?.id])
 const profiles = <div className="room-profile">
  {!room && <label>{c.name}<input required maxLength={40} value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} autoComplete="nickname" /></label>}
  <label>{c.spoken}<select value={profile.spoken} disabled={mic !== 'off' || (!!room && !online)} onChange={e => change({ ...profile, spoken: e.target.value as Lang })}>{LANGUAGES.map(l => <option key={l} value={l}>{names[l]}</option>)}</select></label>
  <label>{c.reading}<select value={profile.reading} disabled={mic !== 'off' || (!!room && !online)} onChange={e => change({ ...profile, reading: e.target.value as Lang })}>{LANGUAGES.map(l => <option key={l} value={l}>{names[l]}</option>)}</select></label>
 </div>
 return <div className={room ? 'room-app room-active' : 'room-app'} lang={profile.reading}>
  {!room && <header className="room-header"><div><h1>{c.title}</h1><p>{c.subtitle}</p></div><span className="room-tag">Web · 日本語 / Deutsch / English</span></header>}
  {error && <div className="room-error" role="alert">{messages[error] ?? errorText}</div>}
  {!room && <form className="room-card room-lobby" onSubmit={enter}><h2>{invite ? c.join : c.host}</h2>{profiles}
   {!invite && <><label>{c.key}<input type="password" value={key} required autoComplete="off" onChange={e => setKey(e.target.value)} placeholder="sk-…" /></label>{inviteRequired && <label>{c.inviteKey}<input type="password" value={accessKey} required autoComplete="off" onChange={e => setAccessKey(e.target.value)} /></label>}<p>{c.keyNote}</p></>}
   <p className="room-privacy">{c.consent}</p><button className="primary" disabled={busy}>{busy ? c.connecting : invite ? c.join : c.connect}</button><button type="button" disabled={busy} onClick={() => void resume()}>{c.resumed}</button>
   <p>{c.budget}</p><a href="/?solo=1">{c.solo}</a>
  </form>}
  {room && <>
   <header className="room-toolbar">
    <h1>{c.title}</h1>
    {!ended && !online && <button onClick={() => void resume()} disabled={busy}>{c.reconnect}</button>}
    <button className="primary" disabled={!online || !self?.approved || mic === 'finishing'} onClick={() => { if (mic === 'off') { setMic('starting'); audio.current?.start() } else { setMic('finishing'); audio.current?.finish() } }}>{mic === 'off' ? c.mic : c.stop}</button>
    <span className="room-mic-state" role="status">{mic === 'on' ? c.speaking : mic === 'starting' ? c.starting : c.stopped}</span>
    <label className="room-check"><input type="checkbox" checked={hearing} disabled={!online || !self?.approved} onChange={e => { const value = e.target.checked; setHearing(value); void audio.current?.hear(value).catch(() => { setError('audio-failed'); setHearing(false) }) }} />{c.hear}</label>
    <button className="room-panel-toggle" aria-expanded={panel} aria-controls="room-options" onClick={() => setPanel(!panel)}>
     {panel ? c.transcript : c.options}{!!pending && <b> · {pending}</b>}
    </button>
    {!ended && <button className="danger" disabled={!online} onClick={() => { if (!self?.host || confirm(c.endConfirm)) act({ type: self?.host ? 'end' : 'leave' }) }}>{self?.host ? c.end : c.leave}</button>}
   </header>
   {ended && <div className="room-card" role="status"><span>{c.ended}</span> <a href="/">{c.newMeeting}</a></div>}
   {!self?.approved && !ended && <p className="room-card" role="status">{c.waiting}</p>}
   <div className={panel ? 'room-layout panel-open' : 'room-layout'}>
    <aside id="room-options">
     <section className="room-card">{profiles}</section>
    <section className="room-card"><h2>{c.participants} · {room.participants.length}</h2>{room.participants.map(p => <div className="room-person" key={p.id}><strong>{p.name}{p.host ? ' ★' : ''}</strong><span>{names[p.spoken]} → {names[p.reading]} {p.speaking ? '●' : p.online ? '○' : '—'}</span>{self?.host && !p.host && <div>{!p.approved && <button disabled={!online} onClick={() => act({ type: 'approve', participantId: p.id })}>{c.approve}</button>}<button disabled={!online} onClick={() => act({ type: 'remove', participantId: p.id })}>{c.remove}</button></div>}</div>)}</section>
    {self?.host && !ended && <section className="room-card"><h2>{c.share}</h2><canvas ref={canvas} aria-label="QR" /><input aria-label={c.share} value={url} readOnly onFocus={e => e.target.select()} /><button onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => setError('clipboard-failed'))}>{copied ? c.copied : c.copy}</button><button disabled={!online} onClick={() => { setCopied(false); act({ type: 'rotate' }) }}>{c.rotate}</button></section>}
     <section className="room-card room-tips"><p>{c.headphones}</p><p>{c.expires}: {new Date(room.expiresAt).toLocaleTimeString()} · {Math.ceil(room.audioSeconds / 60)} / {room.maxAudioSeconds / 60} min</p><p>{c.history}</p><p>{c.downloadNote}</p></section>
    </aside>
    <main className="room-conversation">
     <div className="room-log-head">
      <h2>{c.transcript}</h2>
      <label className="room-check"><input type="checkbox" checked={showOriginal} onChange={e => setShowOriginal(e.target.checked)} />{c.original}</label>
      {!following && <button className="room-latest" onClick={() => setFollowing(true)}>↓ {c.latest}</button>}
    <button disabled={!room.segments.length} onClick={() => download('同時通訳-transcript.txt', room.segments.map(s => `${new Date(s.at).toLocaleTimeString()} ${s.name} (${names[s.lang]})\n${s.text}${s.lang !== profile.reading ? `\n${s.translations[profile.reading] && (!s.final || s.pending?.includes(profile.reading)) ? '[' + c.draft + '] ' : ''}${s.translations[profile.reading] ?? ''}` : ''}`).join('\n\n'))}>{c.export}</button>
     </div>
     <div ref={log} className="room-log" role="log" aria-label={c.transcript} tabIndex={0} aria-live="polite" aria-relevant="additions text"
      onScroll={e => { const el = e.currentTarget; setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 4) }}>
      {!room.segments.length && <div className="room-empty">{c.empty}</div>}
      {room.segments.map(s => {
       const same = s.lang === profile.reading
       const translated = s.translations[profile.reading]
       const draft = !s.final || s.pending?.includes(profile.reading)
       const originalOnly = same || (!translated && s.final && !s.failed && !s.targets.includes(profile.reading))
       return <article className={`room-turn ${draft ? 'draft' : ''}`} key={s.id} data-speaker={s.name}>
        <time>{new Date(s.at).toLocaleTimeString([], { hour12: false })}</time>
        <strong className={s.participantId === room.self ? 'room-me' : ''}>{s.name}</strong>
        <div className="room-text">
         {!same && translated && draft && <small>{c.draft} · </small>}
         <span lang={originalOnly ? s.lang : profile.reading} className="room-translation">{originalOnly ? s.text : translated || (s.failed ? c.unavailable : s.final ? c.translating : '…')}</span>
         {!originalOnly && (showOriginal || !translated) && <span className="room-original" lang={s.lang} title={c.original + ' · ' + names[s.lang]}>{s.text}</span>}
        </div>
       </article>
      })}
     </div>
    </main>
   </div>
  </>}
 </div>
}
