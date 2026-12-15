import { audioCommand, onAudio } from '../../../preload/windowsAudio'
import { bytesToBase64, base64ToBytes } from '../../../preload/browser'
import type { RoomCommand } from '../../../shared/browser/rooms'

/** Mic capture uses the existing AudioWorklet; live original voice has a bounded playout queue. */
export class RoomAudio {
 private input: string | undefined
 private ready = false
 private finishing = false
 private captured = false
 private pending: Uint8Array[] = []
 private pendingBytes = 0
 private timer: ReturnType<typeof setTimeout> | undefined
 private context: AudioContext | undefined
 private next = new Map<string, number>()
 private off: () => void
 constructor(private send: (command: RoomCommand) => void, private error: (message: string) => void) {
  this.off = onAudio(event => {
   if (event.id !== this.input) return
   try {
    if (event.type === 'frame') {
     const bytes = event.pcm as Uint8Array
     if (this.ready) this.send({ type: 'audio', pcm: bytesToBase64(bytes) })
     else { this.pending.push(bytes); this.pendingBytes += bytes.length; if (this.pendingBytes > 192000) throw new Error('microphone-not-ready') }
    }
    if (event.type === 'captured') { this.captured = true; this.finishIfReady() }
    if (event.type === 'error') throw new Error('microphone-denied')
   } catch (e) { this.stop(); this.error(e instanceof Error ? e.message : 'audio-failed') }
  })
 }
 start() {
  if (this.input) return
  this.ready = false; this.finishing = false; this.captured = false; this.pending = []; this.pendingBytes = 0
  this.input = `room-${crypto.randomUUID()}`
  this.timer = setTimeout(() => { this.stop(); this.error('microphone-not-ready') }, 20000)
  audioCommand({ id: this.input, type: 'capture', system: false, rate: 48000, chunk: 2400, device: '', gain: 1 })
  try { this.send({ type: 'start' }) } catch { this.stop(); this.error('disconnected') }
 }
 serverReady() {
  if (!this.input) return
  this.ready = true; clearTimeout(this.timer)
  for (const pcm of this.pending) this.send({ type: 'audio', pcm: bytesToBase64(pcm) })
  this.pending = []; this.pendingBytes = 0; this.finishIfReady()
 }
 finish() {
  if (!this.input || this.finishing) return
  this.finishing = true
  this.timer = setTimeout(() => { this.stop(); this.error('transcription-incomplete') }, 20000)
  audioCommand({ id: this.input, type: 'end' })
 }
 private finishIfReady() { if (this.captured && this.ready) { this.captured = false; this.send({ type: 'finish' }) } }
 stop(notify = true) {
  clearTimeout(this.timer)
  if (this.input) { audioCommand({ id: this.input, type: 'stop' }); if (notify) { try { this.send({ type: 'cancel' }) } catch {} } }
  this.input = undefined; this.pending = []; this.pendingBytes = 0; this.ready = false
 }
 async hear(enabled: boolean) {
  if (!enabled) { const context = this.context; this.context = undefined; this.next.clear(); await context?.close(); return }
  const context = new AudioContext({ sampleRate: 24000 }); this.context = context
  try { await context.resume() } catch (e) { this.context = undefined; await context.close(); throw e }
 }
 voice(participant: string, pcm: string) {
  const context = this.context
  if (!context || context.state !== 'running') return
  const now = context.currentTime, next = Math.max(this.next.get(participant) ?? 0, now + 0.06)
  if (next - now > 0.5) return // Drop late network bursts instead of accumulating seconds of delayed conversation.
  const bytes = base64ToBytes(pcm), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const buffer = context.createBuffer(1, bytes.length / 2, 24000), samples = buffer.getChannelData(0)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination); source.start(next)
  source.onended = () => source.disconnect()
  this.next.set(participant, next + buffer.duration)
 }
 close() { this.stop(false); this.off(); void this.hear(false) }
}
