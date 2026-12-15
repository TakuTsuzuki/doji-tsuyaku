import WebSocket from 'ws'
import { assertCanStart, assertCanContinue, licenseAbortSignal } from './licenseClient'

/** Every SDK retry passes here; active streams are aborted when their lease ends. */
function sendLicensed(signal: AbortSignal, input: Parameters<typeof fetch>[0], init?: RequestInit): ReturnType<typeof fetch> {
  signal.throwIfAborted()
  assertCanStart()
  const signals = [signal]
  if (init?.signal) signals.push(init.signal)
  if (input instanceof Request) signals.push(input.signal)
  return fetch(input, { ...init, signal: AbortSignal.any(signals), redirect: 'error' })
}
export const licensedFetch: typeof fetch = (input, init) => sendLicensed(licenseAbortSignal(), input, init)
/** Bind an SDK client's retries and subsequent steps to the operation's original lease generation. */
export function licensedFetchForSession(): typeof fetch {
  const signal = licenseAbortSignal()
  return (input, init) => sendLicensed(signal, input, init)
}

/** Keep the existing WS consumers and heartbeat; enforce entitlement at the transport. */
export class LicensedWebSocket extends WebSocket {
  constructor(address: string | URL, options?: WebSocket.ClientOptions) {
    assertCanStart()
    super(address, options)
    const signal = licenseAbortSignal()
    const stop = (): void => { this.terminate() }
    signal.addEventListener('abort', stop, { once: true })
    this.once('close', () => signal.removeEventListener('abort', stop))
    if (signal.aborted) stop()
  }

  override send(data: Parameters<WebSocket['send']>[0], options?: Parameters<WebSocket['send']>[1] | ((err?: Error) => void), callback?: (err?: Error) => void): void {
    try { assertCanContinue() } catch {
      this.terminate()
      return
    }
    if (typeof options === 'function' || options === undefined) super.send(data, options)
    else super.send(data, options, callback)
  }
}
