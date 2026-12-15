// Local test server only. No provider calls are made by the browser smoke test:
// the key check is stubbed here, and the browser tests replace the socket.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
const { createBrowserServer } = createRequire(import.meta.url)('../dist/server.cjs')
const port = 18787
const app = createBrowserServer({
  origin: `http://127.0.0.1:${port}`,
  invite: '',
  expiresAt: Date.now() + 300000,
  publicDir: resolve('dist/public'),
  verifyKey: async () => 'ok',
  // Synthetic provider only in this local test entry; production has no bypass switch.
  roomProvider: {
    async start(options) {
      let sent = false
      return {
        sendAudio() {
          if (sent) return
          sent = true
          const text = { ja: '明日、試験を行います。', de: 'Wir testen morgen.', en: 'We will test tomorrow.' }[options.language] ?? 'Test'
          options.onEvent({ utteranceId: 'synthetic', text, isFinal: true, startMs: 0 })
        },
        async flush() {}, async close() {},
      }
    },
    async translate(_text, target) { return { ja: '明日、試験を行います。', de: 'Wir testen morgen.', en: 'We will test tomorrow.' }[target] ?? 'Test' },
  },
})
app.server.listen(port, '127.0.0.1')
process.on('SIGTERM', () => app.close()); process.on('SIGINT', () => app.close())
