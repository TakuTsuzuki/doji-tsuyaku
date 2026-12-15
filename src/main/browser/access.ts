import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export interface Access { key: string; expiresAt: number; abort: AbortController; sockets: Set<() => void> }
interface Entry extends Access { client: string }

export const accessContext = new AsyncLocalStorage<Access>()
export function access(): Access {
  const value = accessContext.getStore()
  if (!value || value.abort.signal.aborted || Date.now() >= value.expiresAt) throw new Error('access-expired')
  return value
}
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

/** Public service mode is selected by leaving the access token empty; a configured token must be a real secret. */
export interface SessionLimits { maxSessions?: number; maxPerClient?: number; sessionMs?: number }

export class Sessions {
  private entries = new Map<string, Entry>()
  readonly maxSessions: number
  readonly maxPerClient: number
  readonly sessionMs: number
  constructor(readonly invite: string, readonly expiresAt: number, limits: SessionLimits = {}) {
    if (invite && (invite.length < 24 || invite.startsWith('replace-with-'))) throw new Error('Configure an access token of at least 24 random characters, or leave it empty for the public service mode')
    if (Number.isNaN(expiresAt)) throw new Error('JIDO_BROWSER_EXPIRES_AT must be an absolute date when set')
    this.maxSessions = limits.maxSessions ?? 200
    this.maxPerClient = limits.maxPerClient ?? 3
    this.sessionMs = limits.sessionMs ?? 8 * 3600_000
    for (const value of [this.maxSessions, this.maxPerClient, this.sessionMs]) if (!Number.isInteger(value) || value <= 0) throw new Error('Session limits must be positive integers')
  }
  get inviteRequired(): boolean { return this.invite !== '' }
  /** Cheap checks that do not need the provider. Run before verifying the key so rejected requests cost nothing. */
  admit(invite: string, key: string, client: string): void {
    this.sweep()
    if (Date.now() >= this.expiresAt) throw new Error('service-ended')
    if (this.inviteRequired && !sameSecret(invite, this.invite)) throw new Error('access-denied')
    if (!/^sk-[A-Za-z0-9_-]{20,512}$/.test(key)) throw new Error('invalid-key')
    if (this.entries.size >= this.maxSessions) throw new Error('capacity')
    let own = 0
    for (const entry of this.entries.values()) if (entry.client === client) own++
    if (own >= this.maxPerClient) throw new Error('client-capacity')
  }
  create(invite: string, key: string, client = 'local'): string {
    this.admit(invite, key, client)
    const token = randomBytes(32).toString('base64url')
    this.entries.set(token, { key, client, expiresAt: Math.min(this.expiresAt, Date.now() + this.sessionMs), abort: new AbortController(), sockets: new Set() })
    return token
  }
  get(token: string): Access | undefined {
    const value = this.entries.get(token)
    if (value && Date.now() >= value.expiresAt) { this.delete(token); return undefined }
    return value
  }
  delete(token: string): void {
    const value = this.entries.get(token)
    if (!value) return
    this.entries.delete(token)
    value.abort.abort()
    for (const close of value.sockets) close()
    value.key = ''
  }
  sweep(): void { for (const [token, value] of this.entries) if (Date.now() >= value.expiresAt) this.delete(token) }
  close(): void { for (const token of this.entries.keys()) this.delete(token) }
}

/** Fixed-window attempt counter per client, so one noisy client cannot lock everyone else out of login. */
export class AttemptLimiter {
  private windows = new Map<string, { start: number; count: number }>()
  constructor(private readonly limit: number, private readonly windowMs = 60_000) {}
  allow(client: string): boolean {
    const now = Date.now()
    const current = this.windows.get(client)
    if (!current || now - current.start >= this.windowMs) { this.windows.set(client, { start: now, count: 1 }); return true }
    current.count++
    return current.count <= this.limit
  }
  sweep(): void {
    const now = Date.now()
    for (const [client, value] of this.windows) if (now - value.start >= this.windowMs) this.windows.delete(client)
  }
}

export type KeyVerdict = 'ok' | 'rejected'
/** Confirms the key with OpenAI before holding it, so typos fail at login and fake keys cannot fill session slots. */
export async function verifyOpenAiKey(key: string): Promise<KeyVerdict> {
  let response: Response
  try {
    response = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new Error('provider-unreachable')
  }
  await response.body?.cancel().catch(() => {})
  if (response.status === 401 || response.status === 403) return 'rejected'
  // 429 means the key is valid but rate-limited or out of quota; processing will report that later.
  if (response.ok || response.status === 429) return 'ok'
  throw new Error('provider-unreachable')
}
