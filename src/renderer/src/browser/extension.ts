/**
 * Link to the optional "Meet連携" browser extension (doji-tsuyaku/extension).
 * The extension's content script on this page relays window messages to the Meet tab,
 * where the translated voice is mixed into the microphone Meet receives.
 */
export interface ExtensionStatus { present: boolean; meetTabs: number; micHooked: boolean }

const NS = 'jido-ext'
export const EXTENSION_OUTPUT = 'extension:meet'

export class ExtensionLink {
  private status: ExtensionStatus = { present: false, meetTabs: 0, micHooked: false }
  private listeners = new Set<(status: ExtensionStatus) => void>()
  private onMessage = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return
    const data = event.data
    if (!data || data.ns !== NS || data.dir !== 'from-ext') return
    const msg = data.msg
    if (msg?.type === 'present') { this.update({ present: true }); this.post({ type: 'hello' }) }
    if (msg?.type === 'status') this.update({ present: true, meetTabs: Number(msg.meetTabs) || 0, micHooked: !!msg.micHooked })
  }
  constructor() {
    window.addEventListener('message', this.onMessage)
    // The content script may have announced itself before this listener existed.
    this.post({ type: 'hello' })
  }
  get current(): ExtensionStatus { return this.status }
  on(listener: (status: ExtensionStatus) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  /** Translated voice, mono PCM16 base64 at 24 kHz as received from the relay. */
  pcm(base64: string): void { this.post({ type: 'pcm', pcm: base64, rate: 24000 }) }
  /** Mute (true) or restore (false) the user's raw microphone inside the meeting. */
  duck(on: boolean): void { this.post({ type: 'duck', on }) }
  close(): void { window.removeEventListener('message', this.onMessage); this.listeners.clear() }
  private post(msg: unknown): void { window.postMessage({ ns: NS, dir: 'to-ext', msg }, location.origin) }
  private update(next: Partial<ExtensionStatus>): void {
    this.status = { ...this.status, ...next }
    for (const listener of this.listeners) listener(this.status)
  }
}
