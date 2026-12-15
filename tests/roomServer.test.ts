import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:net'
import { request } from 'node:http'
import { WebSocket } from 'ws'
import { createBrowserServer } from '../src/main/browser/server'
import { access } from '../src/main/browser/access'
import type { RoomEvent, RoomState } from '../src/shared/browser/rooms'

const key = 'sk-room-test-key-never-sent-to-provider'
const profile = { name: 'Host', spoken: 'ja', reading: 'ja' }
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanups.splice(0)) await close() })

async function fixture() {
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const origin = `http://127.0.0.1:${port}`
  const starts: string[] = []
  const app = createBrowserServer({ origin, invite: '', expiresAt: Date.now() + 60000, publicDir: 'dist/public', verifyKey: async () => 'ok',
    roomProvider: { start: async () => { starts.push(access().key); return { sendAudio() {}, flush: async () => {}, close: async () => {} } }, translate: async text => text } })
  const sockets: WebSocket[] = []
  await new Promise<void>(resolve => app.server.listen(port, '127.0.0.1', resolve))
  cleanups.push(async () => {
    for (const socket of sockets) socket.terminate()
    const closed = new Promise<void>(resolve => app.server.once('close', resolve))
    app.close(); await closed
  })
  const post = (path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(body) })
  const connect = (cookie: string, headers: Record<string, string> = {}) => {
    const ws = new WebSocket(origin.replace('http', 'ws') + '/api/room-socket', { headers: { Origin: origin, Cookie: cookie, ...headers } })
    sockets.push(ws)
    const events: RoomEvent[] = []
    ws.on('message', bytes => events.push(JSON.parse(String(bytes))))
    return new Promise<{ ws: WebSocket; events: RoomEvent[] }>((resolve, reject) => {
      ws.once('open', () => resolve({ ws, events })); ws.on('error', reject)
    })
  }
  const session = await post('/api/session', { apiKey: key })
  expect(session.status).toBe(200)
  const sessionCookie = session.headers.get('set-cookie')!.split(';')[0]
  const create = await post('/api/rooms', { profile }, sessionCookie)
  expect(create.status).toBe(200)
  const memberHeader = create.headers.get('set-cookie')!
  expect(memberHeader).toContain('HttpOnly'); expect(memberHeader).toContain('SameSite=Strict')
  const hostCookie = memberHeader.split(';')[0], state = await create.json() as RoomState
  return { app, origin, starts, post, connect, sessionCookie, hostCookie, state }
}

describe('room HTTP and WebSocket boundary', () => {
  it('requires host authentication, protects mutation origins and requires the member cookie for reads and sockets', async () => {
    const f = await fixture()
    expect((await f.post('/api/rooms', { profile })).status).toBe(401)
    expect((await f.post('/api/rooms/join', { invite: f.state.invite, profile }, '', { Origin: 'https://evil.invalid' })).status).toBe(403)
    expect((await fetch(f.origin + '/api/room')).status).toBe(401)
    expect((await fetch(f.origin + '/api/room', { headers: { Cookie: f.sessionCookie } })).status).toBe(401)
    // Node fetch can replace Host; use the raw HTTP client to exercise the actual boundary.
    const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(f.origin + '/api/room', { headers: { Cookie: f.hostCookie, Host: 'evil.invalid' } }, response => { response.resume(); resolve(response.statusCode) })
      req.on('error', reject); req.end()
    })
    expect(wrongHost).toBe(403)
    await expect(f.connect('')).rejects.toThrow('403')
    await expect(f.connect(f.sessionCookie)).rejects.toThrow('403')
    await expect(f.connect(f.hostCookie, { Origin: 'https://evil.invalid' })).rejects.toThrow('403')
    const host = await f.connect(f.hostCookie)
    await vi.waitFor(() => expect(host.events.some(event => event.type === 'state')).toBe(true))
    expect(f.starts).toEqual([])
  })

  it('admits guests without an API key but enforces approval and host-only commands over the real socket', async () => {
    const f = await fixture(), host = await f.connect(f.hostCookie)
    const joined = await f.post('/api/rooms/join', { invite: f.state.invite, profile: { name: 'Guest', spoken: 'de', reading: 'de', host: true, approved: true } })
    expect(joined.status).toBe(200)
    const guestCookie = joined.headers.get('set-cookie')!.split(';')[0], guestState = await joined.json() as RoomState
    expect(guestState.invite).toBeUndefined(); expect(guestState.segments).toEqual([])
    expect(JSON.stringify(guestState)).not.toContain(key)
    const guest = await f.connect(guestCookie)
    guest.ws.send(JSON.stringify({ type: 'start' }))
    await vi.waitFor(() => expect(guest.events).toContainEqual({ type: 'error', message: 'approval-required' }))
    guest.ws.send(JSON.stringify({ type: 'end' }))
    await vi.waitFor(() => expect(guest.events).toContainEqual({ type: 'error', message: 'host-only' }))
    expect(f.starts).toEqual([])
    host.ws.send(JSON.stringify({ type: 'approve', participantId: guestState.self }))
    await vi.waitFor(() => expect(guest.events.some(event => event.type === 'state' && event.state.participants.some(person => person.id === guestState.self && person.approved))).toBe(true))
    guest.ws.send(JSON.stringify({ type: 'start' }))
    await vi.waitFor(() => expect(guest.events).toContainEqual({ type: 'ready' }))
    expect(f.starts).toEqual([key])
    const closed = new Promise<number>(resolve => guest.ws.once('close', resolve))
    host.ws.send(JSON.stringify({ type: 'remove', participantId: guestState.self }))
    expect(await closed).toBe(4001)
    expect((await fetch(f.origin + '/api/room', { headers: { Cookie: guestCookie } })).status).toBe(401)
    await expect(f.connect(guestCookie)).rejects.toThrow('403')
    expect(host.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('allows only one of two simultaneous connections for a member and releases the slot after disconnect', async () => {
    const f = await fixture()
    const results = await Promise.allSettled([f.connect(f.hostCookie), f.connect(f.hostCookie)])
    const opened = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    expect(opened).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    await expect(f.connect(f.hostCookie)).rejects.toThrow('403')
    const closed = new Promise<void>(resolve => opened[0].ws.once('close', () => resolve()))
    opened[0].ws.close(); await closed
    await vi.waitFor(async () => {
      const state = await (await fetch(f.origin + '/api/room', { headers: { Cookie: f.hostCookie } })).json() as RoomState
      expect(state.participants.find(person => person.id === state.self)?.online).toBe(false)
    })
    const reconnected = await f.connect(f.hostCookie)
    expect(reconnected.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('closes host and guest sockets and invalidates room cookies on host session logout', async () => {
    const f = await fixture(), host = await f.connect(f.hostCookie)
    const joined = await f.post('/api/rooms/join', { invite: f.state.invite, profile: { name: 'Guest', spoken: 'en', reading: 'en' } })
    const guestCookie = joined.headers.get('set-cookie')!.split(';')[0], guest = await f.connect(guestCookie)
    const hostClosed = new Promise<number>(resolve => host.ws.once('close', resolve)), guestClosed = new Promise<number>(resolve => guest.ws.once('close', resolve))
    const logout = await fetch(f.origin + '/api/session', { method: 'DELETE', headers: { Origin: f.origin, Cookie: f.sessionCookie } })
    expect(logout.status).toBe(200)
    expect(await Promise.all([hostClosed, guestClosed])).toEqual([4001, 4001])
    expect((await fetch(f.origin + '/api/room', { headers: { Cookie: f.hostCookie } })).status).toBe(401)
    expect((await fetch(f.origin + '/api/room', { headers: { Cookie: guestCookie } })).status).toBe(401)
    expect((await f.post('/api/rooms/join', { invite: f.state.invite, profile })).status).toBe(400)
  })
})
