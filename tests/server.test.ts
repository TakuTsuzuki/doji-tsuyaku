import { describe, it, expect } from 'vitest'
import { createBrowserServer, type BrowserServerOptions } from '../src/main/browser/server'
import { createServer } from 'node:net'
import { WebSocket } from 'ws'

const invite = 'test-invite-that-is-long-enough'
const key = 'sk-test-key-never-sent-to-a-provider'
const rejectedKey = 'sk-test-key-the-provider-rejects-0000'
const verifyKey = async (value: string) => (value === rejectedKey ? 'rejected' as const : 'ok' as const)

async function fixture(overrides: Partial<BrowserServerOptions> = {}) {
  const probe = createServer()
  await new Promise<void>(r => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>(r => probe.close(() => r()))
  const origin = `http://127.0.0.1:${port}`
  const app = createBrowserServer({ origin, invite, expiresAt: Date.now() + 60000, publicDir: 'dist/public', verifyKey, ...overrides })
  await new Promise<void>(r => app.server.listen(port, '127.0.0.1', r))
  return { ...app, origin }
}
const post = (origin: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(origin + '/api/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
async function login(origin: string, body: unknown = { invite, apiKey: key }, headers: Record<string, string> = {}) {
  const res = await post(origin, body, headers)
  expect(res.status).toBe(200)
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('SameSite=Strict')
  expect(await res.text()).not.toContain(key)
  return cookie.split(';')[0]
}

describe('HTTP/WS boundary', () => {
  it('blocks unauthenticated and cross-origin calls', async () => {
    const f = await fixture()
    try {
      expect((await fetch(f.origin + '/api/session')).status).toBe(401)
      expect((await post(f.origin, { invite, apiKey: key }, { Origin: 'https://evil.invalid' })).status).toBe(403)
      expect((await fetch(f.origin + '/src/main/credentials.ts')).status).toBe(404)
      const cookie = await login(f.origin)
      expect((await fetch(f.origin + '/api/session', { headers: { Cookie: cookie } })).status).toBe(200)
      await fetch(f.origin + '/api/session', { method: 'DELETE', headers: { Origin: f.origin, Cookie: cookie } })
      expect((await fetch(f.origin + '/api/session', { headers: { Cookie: cookie } })).status).toBe(401)
    } finally { f.close() }
  })
  it('rejects cross-origin WS; logout closes authorized WS', async () => {
    const f = await fixture()
    try {
      const cookie = await login(f.origin)
      const bad = new WebSocket(f.origin.replace('http', 'ws') + '/api/socket', { headers: { Origin: 'https://evil.invalid', Cookie: cookie } })
      await new Promise<void>(resolve => bad.on('error', () => resolve()))
      const good = new WebSocket(f.origin.replace('http', 'ws') + '/api/socket', { headers: { Origin: f.origin, Cookie: cookie } })
      await new Promise<void>((r, j) => { good.on('open', r); good.on('error', j) })
      const closed = new Promise<number>(r => good.on('close', r))
      await fetch(f.origin + '/api/session', { method: 'DELETE', headers: { Origin: f.origin, Cookie: cookie } })
      expect(await closed).toBe(4001)
    } finally { f.close() }
  })
})

describe('public service mode', () => {
  it('needs only an API key and tells the client no access token is required', async () => {
    const f = await fixture({ invite: '', expiresAt: Infinity })
    try {
      expect(await (await fetch(f.origin + '/api/config')).json()).toEqual({ inviteRequired: false, serviceEndsAt: null })
      await login(f.origin, { apiKey: key })
    } finally { f.close() }
  })
  it('reports actionable login failures and holds no session for a rejected key', async () => {
    const f = await fixture()
    try {
      expect(await (await fetch(f.origin + '/api/config')).json()).toMatchObject({ inviteRequired: true })
      const wrong = await post(f.origin, { invite: 'wrong', apiKey: key })
      expect([wrong.status, await wrong.json()]).toEqual([403, { error: 'access-denied' }])
      const malformed = await post(f.origin, { invite, apiKey: 'not-a-key' })
      expect([malformed.status, await malformed.json()]).toEqual([400, { error: 'invalid-key' }])
      const rejected = await post(f.origin, { invite, apiKey: rejectedKey })
      expect([rejected.status, await rejected.json()]).toEqual([401, { error: 'key-rejected' }])
      expect(rejected.headers.get('set-cookie')).toBeNull()
    } finally { f.close() }
  })
  it('rate-limits login per client, not for everyone', async () => {
    const f = await fixture({ invite: '', expiresAt: Infinity, trustProxy: true, loginAttemptsPerMinute: 3 })
    try {
      const noisy = { 'X-Forwarded-For': '203.0.113.9' }
      for (let i = 0; i < 3; i++) expect((await post(f.origin, { apiKey: 'bad' }, noisy)).status).toBe(400)
      const blocked = await post(f.origin, { apiKey: key }, noisy)
      expect([blocked.status, await blocked.json()]).toEqual([429, { error: 'rate-limit' }])
      await login(f.origin, { apiKey: key }, { 'X-Forwarded-For': '198.51.100.7' })
    } finally { f.close() }
  })
  it('caps sessions per client and still lets the caller re-login at the cap', async () => {
    const f = await fixture({ invite: '', expiresAt: Infinity, maxPerClient: 2 })
    try {
      await login(f.origin, { apiKey: key })
      const second = await login(f.origin, { apiKey: key })
      const third = await post(f.origin, { apiKey: key })
      expect([third.status, await third.json()]).toEqual([429, { error: 'client-capacity' }])
      await login(f.origin, { apiKey: key }, { Cookie: second })
    } finally { f.close() }
  })
  it('answers health checks regardless of Host', async () => {
    const f = await fixture()
    try {
      const res = await fetch(f.origin + '/healthz', { headers: { Host: 'internal.invalid' } })
      expect([res.status, await res.text()]).toEqual([200, 'ok'])
    } finally { f.close() }
  })
})
