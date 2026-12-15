import { randomBytes, randomUUID } from 'node:crypto'
import { accessContext, AttemptLimiter, type Access } from './access'
import { preview, windows, type Result } from './translationWindows'
import { OpenAiRealtimeStt, ROOM_TRANSCRIPTION_MODEL } from '../pipeline/stt/openaiSpeech'
import type { SttSession, SttSessionOptions } from '../pipeline/stt/SttProvider'
import { LlmTranslator } from '../pipeline/translate/openai'
import { browserLlm } from '../pipeline/llm'
import { config } from '../config'
import { downsample48to16, downsample48to24 } from '../../shared/pcm'
import type { Lang } from '../../shared/types'
import type { Profile, Participant, RoomCommand, RoomEvent, RoomSegment, RoomState } from '../../shared/browser/rooms'

export interface RoomProvider {
 start(options: SttSessionOptions): Promise<SttSession>
 translate(text: string, target: Lang, signal: AbortSignal, context: string): Promise<string>
}
const provider: RoomProvider = {
 start: options => new OpenAiRealtimeStt({
  ...config.openaiStt, modelChoice: 'default', models: { ...config.openaiStt.models, default: ROOM_TRANSCRIPTION_MODEL },
 }).start(options),
 async translate(text, target, signal, context) {
  let output = ''
  signal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  for await (const delta of new LlmTranslator(browserLlm()).translateStream({ text, targetLang: target, mode: 'subtitle', context, signal })) {
   output += delta
   if (output.length > Math.min(24000, text.length * 8 + 1024)) throw new Error('translation-limit')
  }
  if (!output.trim()) throw new Error('empty-translation')
  return output
 },
}
interface Revision {
 segment: RoomSegment; previous?: string; before: string; after: string; source: string
 streamed: boolean; running: boolean; version: number; request?: AbortController
 results: Partial<Record<Lang, Result[]>>
}
interface Capture { last?: string; id: string; access: Access; started: number; bytes: number; audioCredit: number; lastAudioAt: number; stt?: SttSession; finishing: boolean; timer: ReturnType<typeof setTimeout> }
interface Member extends Participant { token: string; room: Room; send?: (event: RoomEvent) => void; disconnect?: () => void; capture?: Capture; starts: AttemptLimiter }
interface Room {
 id: string; invite: string; owner: Access; access: Access; expiresAt: number; createdAt: number
 members: Map<string, Member>; segments: Map<string, RoomSegment>; audioBytes: number; characters: number; starts: number
 queue: Promise<void>; lanes: Promise<void>[]; lane: number; pending: number; cleanup(): void
}
const MAX_MEMBERS = 8, MAX_AUDIO_SECONDS = 180 * 60, MAX_CHARACTERS = 60_000, MAX_SEGMENTS = 200
const secret = () => randomBytes(32).toString('base64url')

/** One process owns a room. Only its host Access can pay; no credential is serialized to a participant. */
export class Rooms {
 private revisions = new WeakMap<RoomSegment, Revision>()
 private rooms = new Map<string, Room>()
 private members = new Map<string, Member>()
 constructor(private api: RoomProvider = provider) {}
 create(owner: Access, profile: Profile): Member {
  if (owner.abort.signal.aborted || Date.now() >= owner.expiresAt) throw new Error('authentication-required')
  for (const room of this.rooms.values()) if (room.owner === owner) throw new Error('room-already-open')
  const abort = new AbortController()
  const room: Room = {
   id: randomUUID(), invite: secret(), owner, access: { ...owner, abort, sockets: new Set() },
   expiresAt: Math.min(owner.expiresAt, Date.now() + 3600_000), createdAt: Date.now(),
   members: new Map(), segments: new Map(), audioBytes: 0, characters: 0, starts: 0, pending: 0, queue: Promise.resolve(), lanes: [Promise.resolve(), Promise.resolve(), Promise.resolve()], lane: 0, cleanup: () => {},
  }
  const stop = () => this.end(room, 'host-session-ended')
  owner.abort.signal.addEventListener('abort', stop, { once: true })
  room.cleanup = () => owner.abort.signal.removeEventListener('abort', stop)
  this.rooms.set(room.id, room)
  return this.add(room, profile, true)
 }
 join(invite: string, profile: Profile): Member {
  const room = [...this.rooms.values()].find(r => r.invite === invite)
  if (!room || !this.active(room)) throw new Error('room-unavailable')
  if (room.members.size >= MAX_MEMBERS) throw new Error('room-full')
  const member = this.add(room, profile, false)
  this.broadcastState(room)
  return member
 }
 private add(room: Room, profile: Profile, host: boolean): Member {
  const member: Member = { ...profile, id: randomUUID(), token: secret(), room, host, approved: host, online: false, speaking: false, starts: new AttemptLimiter(10) }
  room.members.set(member.id, member); this.members.set(member.token, member)
  return member
 }
 get(token: string): Member | undefined {
  const member = this.members.get(token)
  return member && this.active(member.room) ? member : undefined
 }
 state(member: Member): RoomState {
  const r = member.room
  const people = [...r.members.values()].filter(p => member.host || p.approved || p === member)
  return { id: r.id, self: member.id, expiresAt: r.expiresAt,
   participants: people.map(({ id, name, spoken, reading, host, approved, online, speaking }) => ({ id, name, spoken, reading, host, approved, online, speaking })),
   segments: member.approved ? [...r.segments.values()] : [],
   ...(member.host ? { invite: r.invite } : {}), audioSeconds: Math.ceil(r.audioBytes / 96000), maxAudioSeconds: MAX_AUDIO_SECONDS }
 }
 connect(member: Member, send: (event: RoomEvent) => void, disconnect: () => void): () => void {
  if (member.send) throw new Error('already-connected')
  member.send = send; member.disconnect = disconnect; member.online = true
  this.broadcastState(member.room)
  return () => {
   if (member.send !== send) return
   this.stopCapture(member); member.send = undefined; member.disconnect = undefined; member.online = false
   // Host disconnect stops microphones and new translation requests; an already sent request may finish.
   if (member.host) for (const p of member.room.members.values()) this.stopCapture(p)
   this.broadcastState(member.room)
  }
 }
 async command(member: Member, c: RoomCommand): Promise<void> {
  const room = member.room
  if (!this.active(room) || !room.members.has(member.id)) throw new Error('room-unavailable')
  if (c.type === 'leave') { if (member.host) this.end(room, 'host-ended'); else this.remove(member); return }
  if (c.type === 'end' || c.type === 'rotate' || c.type === 'approve' || c.type === 'remove') {
   if (!member.host) throw new Error('host-only')
   if (c.type === 'end') { this.end(room, 'host-ended'); return }
   if (c.type === 'rotate') room.invite = secret()
   else if (c.type === 'approve' || c.type === 'remove') {
    const other = room.members.get(c.participantId)
    if (!other || other.host) throw new Error('invalid-participant')
    if (c.type === 'remove') { this.remove(other); return }
    other.approved = true
   }
   this.broadcastState(room); return
  }
  if (c.type === 'profile') {
   if (member.capture) throw new Error('stop-microphone-first')
   Object.assign(member, c.profile); this.broadcastState(room); return
  }
  if (!member.approved) throw new Error('approval-required')
  if (c.type === 'cancel') { this.stopCapture(member); this.broadcastState(room); return }
  if (c.type === 'finish') { await this.finish(member); return }
  if (c.type === 'audio') {
   const cap = member.capture
   if (!cap || cap.finishing) return
   if (!cap.stt) throw new Error('microphone-not-ready')
   const pcm = Buffer.from(c.pcm, 'base64')
   if (!pcm.length || pcm.length > 9600 || pcm.length % 6) throw new Error('invalid-pcm')
   const now = Date.now()
   cap.audioCredit = Math.min(192000, cap.audioCredit + Math.max(0, now - cap.lastAudioAt) * 96)
   cap.lastAudioAt = now
   if (pcm.length > cap.audioCredit) { this.stopCapture(member); this.broadcastState(room); throw new Error('audio-rate-limit') }
   cap.audioCredit -= pcm.length
   cap.bytes += pcm.length; room.audioBytes += pcm.length
   if (room.audioBytes > MAX_AUDIO_SECONDS * 96000) { this.end(room, 'audio-limit'); return }
   const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length))
   accessContext.run(cap.access, () => cap.stt!.sendAudio(Buffer.from(downsample48to16(samples).buffer)))
   const voice = Buffer.from(downsample48to24(samples).buffer).toString('base64')
   for (const p of room.members.values()) if (p !== member && p.approved) p.send?.({ type: 'voice', participantId: member.id, pcm: voice })
   return
  }
  if (c.type === 'start') await this.start(member)
 }
 private async start(member: Member) {
  const room = member.room
  if (member.capture) throw new Error('microphone-already-started')
  if (![...room.members.values()].some(p => p.host && p.online)) throw new Error('host-offline')
  if (!member.starts.allow('start') || ++room.starts > 240) throw new Error('start-limit')
  const abort = new AbortController()
  const cap: Capture = { id: randomUUID(), access: { ...room.access, abort, sockets: new Set() }, started: Date.now(), bytes: 0, audioCredit: 192000, lastAudioAt: Date.now(), finishing: false,
   timer: setTimeout(() => { this.stopCapture(member); member.send?.({ type: 'error', message: 'microphone-timeout' }) }, 3600_000) }
  member.capture = cap
  try {
   cap.stt = await accessContext.run(cap.access, () => this.api.start({ language: member.spoken, sampleRate: 16000,
    onError: () => { if (member.capture === cap) { this.stopCapture(member); member.send?.({ type: 'error', message: 'transcription-failed' }); this.broadcastState(room) } },
    onEvent: event => {
     if (member.capture !== cap || !this.active(room)) return
     const id = `${member.id}-${cap.id}-${event.utteranceId}`
     let segment = room.segments.get(id)
     if (segment?.final) return
     if (!event.text.trim()) {
      // A final transcript may retract a speculative recognition entirely.
      if (segment && event.isFinal) {
       this.revisions.get(segment)?.request?.abort()
       room.segments.delete(id)
       this.broadcastState(room)
      }
      return
     }
     if (event.isFinal) room.characters += event.text.length
     if (room.characters > MAX_CHARACTERS || event.text.length > MAX_CHARACTERS) { this.end(room, 'text-limit'); return }
     if (!segment) {
      segment = { id, participantId: member.id, name: member.name, lang: member.spoken, text: '', translations: {}, targets: [], final: false, at: cap.started + event.startMs }
      room.segments.set(id, segment)
      this.revisions.set(segment, { segment, previous: cap.last, before: '', after: '', source: '', streamed: false, running: false, version: 0, results: {} })
      cap.last = id
     }
     segment.text = event.text
     segment.final = event.isFinal
     this.trimHistory(room)
     if (room.segments.size > MAX_SEGMENTS) room.segments.delete(room.segments.keys().next().value!)
     const revision = this.revisions.get(segment)!
     revision.streamed ||= !event.isFinal
     const source = event.isFinal ? event.text : preview(event.text)
     if (!source && revision.source && !event.text.startsWith(revision.source)) {
      revision.request?.abort()
      revision.source = ''
      segment.translations = {}
      segment.pending = []
     }
     if (source.trim() && (event.isFinal || source !== revision.source)) {
      const previous = revision.previous && room.segments.get(revision.previous)
      if (previous) {
       revision.before = previous.text.slice(-160)
       const prior = this.revisions.get(previous)!
       // Revisit a streamed turn once the next clause gives it meaning.
       // Also repair the context if recognition changes that clause.
       if (prior.streamed && (!prior.after || (event.isFinal && !source.startsWith(prior.after)))) {
        prior.after = source.slice(0, 160)
        if (prior.source && (prior.running || room.pending < 20)) {
         this.queueTranslation(room, cap, prior, prior.source)
         this.broadcast(room, { type: 'segment', segment: previous })
        }
       }
      }
      segment.targets = [...new Set([...room.members.values()].filter(p => p.approved).map(p => p.reading))].filter(l => l !== segment.lang)
      this.queueTranslation(room, cap, revision, source)
     }
     this.broadcast(room, { type: 'segment', segment })
    },
   }))
   if (member.capture !== cap || !this.active(room)) { await cap.stt.close(); return }
   member.speaking = true; member.send?.({ type: 'ready' }); this.broadcastState(room)
  } catch {
   if (member.capture === cap) { this.stopCapture(member); member.send?.({ type: 'error', message: 'transcription-failed' }); this.broadcastState(room) }
  }
 }
 private queueTranslation(room: Room, cap: Capture, revision: Revision, source: string) {
  const { segment } = revision
  if (!segment.targets.length) {
   revision.request?.abort()
   segment.translations = {}
   segment.pending = []
   return
  }
  if (!revision.running && room.pending >= 20) {
   if (segment.final) { segment.failed = true; segment.translations = {} }
   return
  }
  if (!source.startsWith(revision.source) || (segment.final && source !== revision.source)) revision.request?.abort()
  revision.source = source
  revision.version++
  segment.failed = false
  segment.pending = [...segment.targets]
  if (revision.running) return // Coalesce deltas into one next pass per turn.
  revision.running = true
  room.pending++
  const lane = room.lane++ % room.lanes.length
  room.lanes[lane] = room.lanes[lane].then(async () => {
   try {
    let version: number
    do {
     version = revision.version
     const request = revision.request = new AbortController()
     const signal = AbortSignal.any([request.signal, room.access.abort.signal, ...(!segment.final ? [cap.access.abort.signal] : [])])
     const current = () => !signal.aborted && this.active(room) && room.segments.get(segment.id) === segment
     if (!current() || !revision.source) return
     const parts = windows(revision.source, revision.before, revision.after)
     await Promise.all(segment.targets.map(async target => {
      const cache = revision.results[target] ??= []
      try {
       for (const [i, part] of parts.entries()) {
        if (!current()) return
        if (cache[i]?.text === part.text && cache[i].context === part.context) continue
        if (![...room.members.values()].some(p => p.host && p.online)) throw new Error('host-offline')
        const output = await accessContext.run(room.access, () => this.api.translate(part.text, target, signal, part.context))
        if (!current()) return
        if (!output.trim() || output.length > Math.min(24000, part.text.length * 8 + 1024)) throw new Error('translation-limit')
        cache[i] = { ...part, output }
       }
       cache.length = parts.length
       segment.translations[target] = cache.map(p => p.output).join(target === 'ja' || target === 'zh' ? '' : ' ')
       this.trimHistory(room)
      } catch {
       if (!current() || version !== revision.version) return
       segment.failed = true
       delete segment.translations[target]
      }
      if (version === revision.version) segment.pending = segment.pending?.filter(l => l !== target)
      if (current()) this.broadcast(room, { type: 'segment', segment })
     }))
    } while (version !== revision.version)
   } finally { revision.running = false; room.pending-- }
  }).catch(() => {})
  room.queue = Promise.all(room.lanes).then(() => {})
 }
 private async finish(member: Member) {
  const cap = member.capture
  if (!cap || cap.finishing) return
  if (!cap.stt) throw new Error('microphone-not-ready')
  cap.finishing = true
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
   await Promise.race([accessContext.run(cap.access, async () => { await cap.stt!.flush?.(); await cap.stt!.close() }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('finish-timeout')), 15000) })])
  } catch { member.send?.({ type: 'error', message: 'transcription-incomplete' }) }
  finally { clearTimeout(timer); if (member.capture === cap) { this.stopCapture(member); this.broadcastState(member.room) } }
 }
 private stopCapture(member: Member) {
  const cap = member.capture
  member.capture = undefined; member.speaking = false
  if (!cap) return
  clearTimeout(cap.timer); cap.access.abort.abort(); cap.access.key = ''; void cap.stt?.close().catch(() => {})
  member.send?.({ type: 'stopped' })
 }
 private remove(member: Member) {
  this.stopCapture(member); member.send?.({ type: 'ended', reason: 'removed' })
  member.room.members.delete(member.id); this.members.delete(member.token); member.disconnect?.(); this.broadcastState(member.room)
 }
 private active(room: Room): boolean {
  if (!this.rooms.has(room.id)) return false
  if (Date.now() >= room.expiresAt || room.owner.abort.signal.aborted) { this.end(room, 'expired'); return false }
  return true
 }
 private trimHistory(room: Room) {
  let total = 0
  const rows = [...room.segments.values()]
  for (const row of rows.reverse()) {
   total += row.text.length + Object.values(row.translations).reduce((n, s) => n + (s?.length ?? 0), 0)
   if (total > 200000) room.segments.delete(row.id)
  }
 }
 private broadcast(room: Room, event: RoomEvent) { for (const m of room.members.values()) if (m.approved) m.send?.(event) }
 private broadcastState(room: Room) { if (this.rooms.has(room.id)) for (const m of room.members.values()) m.send?.({ type: 'state', state: this.state(m) }) }
 private end(room: Room, reason: string) {
  if (!this.rooms.delete(room.id)) return
  room.access.abort.abort(); room.access.key = ''; room.cleanup()
  for (const member of room.members.values()) { this.stopCapture(member); member.send?.({ type: 'ended', reason }); this.members.delete(member.token); member.disconnect?.() }
  room.members.clear(); room.segments.clear()
 }
 sweep() { for (const room of this.rooms.values()) this.active(room) }
 close() { for (const room of this.rooms.values()) this.end(room, 'server-stopped') }
}
