import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import { Sessions, AttemptLimiter, accessContext, verifyOpenAiKey, type KeyVerdict, type SessionLimits } from './access'
import { BrowserRuntime } from './runtime'
import { parseCommand } from '../../shared/browser/protocol'
import { Rooms, type RoomProvider } from './rooms'
import { parseProfile, parseRoomCommand } from '../../shared/browser/rooms'

export interface BrowserServerOptions extends SessionLimits {
  origin: string
  /** Empty string = public service mode (anyone with their own API key). */
  invite: string
  /** Absolute end of service; Infinity when the deployment has no end date. */
  expiresAt: number
  publicDir: string
  /** Use the right-most X-Forwarded-For entry as the client address. Only enable behind a reverse proxy you control. */
  trustProxy?: boolean
  loginAttemptsPerMinute?: number
  verifyKey?: (key: string) => Promise<KeyVerdict>
  roomProvider?: RoomProvider
}

/** Login failures the client can act on. Anything else is reported as a generic failure. */
const LOGIN_ERRORS: Record<string, number> = {
  'access-denied': 403, 'service-ended': 403, 'invalid-key': 400, 'key-rejected': 401,
  'capacity': 503, 'client-capacity': 429, 'rate-limit': 429, 'provider-unreachable': 502,
}
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
}

export function createBrowserServer(options: BrowserServerOptions) {
  const origin = new URL(options.origin)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if (origin.origin !== options.origin || !(origin.protocol === 'https:' || (origin.protocol === 'http:' && local))) throw new Error('HTTPS public origin is required')
  const rooms = new Rooms(options.roomProvider)
  const roomAttempts = new AttemptLimiter(20)
  const sessions = new Sessions(options.invite, options.expiresAt, options)
  const attempts = new AttemptLimiter(options.loginAttemptsPerMinute ?? 10)
  const verifyKey = options.verifyKey ?? verifyOpenAiKey
  const token = (req: IncomingMessage) => req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('jido_session='))?.slice(13) ?? ''
  const client = (req: IncomingMessage) => {
    if (options.trustProxy) {
      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean).at(-1)
      if (forwarded) return forwarded
    }
    return req.socket.remoteAddress ?? 'unknown'
  }
  const memberToken = (req: IncomingMessage) => req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('douji_member='))?.slice(13) ?? ''
  const secure = origin.protocol === 'https:' ? '; Secure' : ''
  const cookie = (value: string, maxAge: number) => `jido_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`

  const memberCookie = (value: string) => `douji_member=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600${secure}`
  const readJson = async (req: IncomingMessage) => {
    if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('json-required')
    const chunks: Buffer[] = []; let size = 0
    for await (const chunk of req) { size += chunk.length; if (size > 4096) throw new Error('too-large'); chunks.push(chunk) }
    return JSON.parse(Buffer.concat(chunks).toString())
  }

  const login = async (req: IncomingMessage, res: ServerResponse, json: (status: number, body: unknown) => void) => {
    if (!attempts.allow(client(req))) throw new Error('rate-limit')
    if (!req.headers['content-type']?.startsWith('application/json')) { json(415, { error: 'json-required' }); return }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 4096) { json(413, { error: 'too-large' }); return }
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const invite = typeof body.invite === 'string' ? body.invite : ''
    if (typeof body.apiKey !== 'string') { json(400, { error: 'invalid-input' }); return }
    // Release the caller's previous session first, so re-login works even at capacity.
    sessions.delete(token(req))
    sessions.admit(invite, body.apiKey, client(req))
    if (await verifyKey(body.apiKey) !== 'ok') throw new Error('key-rejected')
    const next = sessions.create(invite, body.apiKey, client(req))
    res.setHeader('Set-Cookie', cookie(next, Math.ceil(sessions.sessionMs / 1000)))
    json(200, { expiresAt: sessions.get(next)!.expiresAt })
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    res.setHeader('Permissions-Policy', 'microphone=(self), display-capture=(self), speaker-selection=(self)')
    if (origin.protocol === 'https:') res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    try {
      const path = new URL(req.url ?? '/', options.origin).pathname
      // Platform health checks may use an internal Host; this endpoint reveals nothing.
      if (path === '/healthz' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return }
      if (req.headers.host !== origin.host) { json(403, { error: 'origin-denied' }); return }
      if (path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.headers.origin !== options.origin) { json(403, { error: 'origin-denied' }); return }
        if (path === '/api/config' && req.method === 'GET') { json(200, { inviteRequired: sessions.inviteRequired, serviceEndsAt: Number.isFinite(sessions.expiresAt) ? sessions.expiresAt : null }); return }
        if (path === '/api/session' && req.method === 'POST') {
          try { await login(req, res, json) } catch (error) {
            const code = error instanceof Error ? error.message : ''
            json(LOGIN_ERRORS[code] ?? 400, { error: code in LOGIN_ERRORS ? code : 'request-failed' })
          }
          return
        }
        if (path === '/api/session' && req.method === 'DELETE') { sessions.delete(token(req)); res.setHeader('Set-Cookie', cookie('', 0)); json(200, { ok: true }); return }
        if (path === '/api/room' && req.method === 'GET') {
          const member = rooms.get(memberToken(req))
          json(member ? 200 : 401, member ? rooms.state(member) : { error: 'room-unavailable' }); return
        }
        if ((path === '/api/rooms' || path === '/api/rooms/join') && req.method === 'POST') {
          try {
            if (!roomAttempts.allow(client(req))) throw new Error('rate-limit')
            if (rooms.get(memberToken(req))) throw new Error('already-in-room')
            const body = await readJson(req)
            const profile = parseProfile(body.profile)
            const session = sessions.get(token(req))
            if (path === '/api/rooms' && !session) { json(401, { error: 'authentication-required' }); return }
            if (path.endsWith('/join') && (typeof body.invite !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.invite))) throw new Error('room-unavailable')
            const member = path === '/api/rooms' ? rooms.create(session!, profile) : rooms.join(body.invite, profile)
            res.setHeader('Set-Cookie', memberCookie(member.token)); json(200, rooms.state(member))
          } catch (e) {
            const code = e instanceof Error ? e.message : ''
            const known = ['rate-limit','already-in-room','room-already-open','room-full','room-unavailable','invalid-profile']
            json(code === 'rate-limit' ? 429 : 400, { error: known.includes(code) ? code : 'request-failed' })
          }
          return
        }
        const session = sessions.get(token(req))
        if (!session) { json(401, { error: 'authentication-required' }); return }
        if (path === '/api/session' && req.method === 'GET') { json(200, { expiresAt: session.expiresAt }); return }
        json(404, { error: 'not-found' }); return
      }
      if (req.method !== 'GET') { json(405, { error: 'method-not-allowed' }); return }
      const root = resolve(options.publicDir), file = resolve(root, '.' + decodeURIComponent(path === '/' ? '/index.html' : path))
      if (!file.startsWith(root + sep)) { json(404, { error: 'not-found' }); return }
      let content: Buffer
      try { content = await readFile(file) } catch { json(404, { error: 'not-found' }); return }
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' }); res.end(content)
    } catch { if (!res.headersSent) json(400, { error: 'request-failed' }) }
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/api/room-socket') {
      const member = rooms.get(memberToken(req))
      if (req.headers.host !== origin.host || req.headers.origin !== options.origin || !member || member.send) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return }
      wss.handleUpgrade(req, socket, head, opened => {
        const detach = rooms.connect(member, event => {
          if (opened.readyState !== WebSocket.OPEN) return
          if (opened.bufferedAmount > 256000) { opened.terminate(); return }
          opened.send(JSON.stringify(event))
        }, () => opened.close(4001, 'room-ended'))
        const limiter = new AttemptLimiter(60)
        let alive = true
        const pulse = setInterval(() => { if (!alive) { opened.terminate(); return }; alive = false; opened.ping() }, 15000)
        opened.on('pong', () => { alive = true })
        opened.on('message', (bytes, binary) => {
          try {
            if (binary || bytes.toString().length > 16000) throw new Error('invalid-message')
            const command = parseRoomCommand(JSON.parse(bytes.toString()))
            if (command.type !== 'audio' && !limiter.allow('commands')) throw new Error('command-rate-limit')
            void rooms.command(member, command).catch(e => {
              const allowed = ['host-only','approval-required','stop-microphone-first','host-offline','start-limit','audio-rate-limit','microphone-not-ready','microphone-already-started','invalid-participant']
              const code = e instanceof Error ? e.message : ''
              if (opened.readyState === WebSocket.OPEN) opened.send(JSON.stringify({ type: 'error', message: allowed.includes(code) ? code : 'operation-failed' }))
            })
          } catch { opened.close(4002, 'invalid-message') }
        })
        opened.on('error', () => opened.terminate())
        opened.on('close', () => { clearInterval(pulse); detach() })
      })
      return
    }
    const session = sessions.get(token(req))
    if (req.headers.host !== origin.host || req.headers.origin !== options.origin || req.url !== '/api/socket' || !session || session.sockets.size >= 2) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return }
    let ws: WebSocket | undefined
    const stop = () => ws?.close(4001, 'session-ended')
    // Reserve the slot before the async handshake so concurrent upgrades cannot exceed the limit.
    session.sockets.add(stop)
    wss.handleUpgrade(req, socket, head, opened => {
      ws = opened
      const runtime = new BrowserRuntime(session, event => {
        if (opened.readyState !== WebSocket.OPEN) return
        if (opened.bufferedAmount > 2 * 1024 * 1024) { runtime.close(); opened.close(4008, 'slow-consumer'); return }
        opened.send(JSON.stringify(event))
      })
      let alive = true
      const pulse = setInterval(() => { if (!alive) { opened.terminate(); return } alive = false; opened.ping() }, 30_000)
      opened.on('pong', () => { alive = true })
      opened.on('message', (bytes, binary) => accessContext.run(session, () => {
        if (binary) { opened.close(4002, 'invalid-message'); return }
        try {
          const cmd = parseCommand(JSON.parse(bytes.toString()))
          void runtime.command(cmd).catch(() => { runtime.close(); opened.close(4002, 'invalid-operation') })
        } catch { runtime.close(); opened.close(4002, 'invalid-message') }
      }))
      opened.on('error', () => runtime.close())
      opened.on('close', () => { clearInterval(pulse); session.sockets.delete(stop); runtime.close() })
    })
    socket.on('close', () => { if (!ws) session.sockets.delete(stop) })
  })
  const timer = setInterval(() => { sessions.sweep(); attempts.sweep(); roomAttempts.sweep(); rooms.sweep() }, 250); timer.unref()
  server.on('close', () => { clearInterval(timer); rooms.close(); sessions.close(); wss.close() })
  return { server, sessions, rooms, close: () => { rooms.close(); sessions.close(); for (const ws of wss.clients) ws.terminate(); server.close() } }
}

if (process.env.JIDO_BROWSER_AUTOSTART === '1') {
  const port = Number(process.env.PORT ?? 8787)
  const host = process.env.JIDO_BROWSER_LISTEN_HOST ?? '127.0.0.1'
  const origin = process.env.JIDO_BROWSER_ORIGIN ?? `http://127.0.0.1:${port}`
  const ends = process.env.JIDO_BROWSER_EXPIRES_AT
  const app = createBrowserServer({
    origin,
    invite: process.env.JIDO_BROWSER_ACCESS_TOKEN ?? '',
    expiresAt: ends ? Date.parse(ends) : Infinity,
    publicDir: resolve(__dirname, 'public'),
    trustProxy: process.env.JIDO_BROWSER_TRUST_PROXY === '1',
    maxSessions: process.env.JIDO_BROWSER_MAX_SESSIONS ? Number(process.env.JIDO_BROWSER_MAX_SESSIONS) : undefined,
  })
  app.server.listen(port, host, () => console.log(`同時通訳: ${origin} (${app.sessions.inviteRequired ? 'access token required' : 'public mode'})`))
  process.on('SIGTERM', () => app.close()); process.on('SIGINT', () => app.close())
}
