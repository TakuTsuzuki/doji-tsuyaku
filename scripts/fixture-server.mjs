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
      let sent = false, frame = 0
      return {
        sendAudio() {
          if (options.language === 'ko') {
            // Each step requires a fresh audio frame from the same browser capture.
            frame++
            const report = '측정 오차는 0.18 mm입니다. '.repeat(700).slice(0, 12000)
            if (frame === 1 || frame === 3 || frame === 5) {
              const text = report + (frame === 1 ? '' : '끝') + (frame === 5 ? '입니다.' : '')
              options.onEvent({ utteranceId: 'report', text, isFinal: frame === 5, startMs: 0 })
            }
            if (frame === 10) options.onEvent({ utteranceId: 'next', text: '계속합니다.', isFinal: true, startMs: 500 })
            return
          }
          if (sent) return
          sent = true
          const text = { ja: '明日、試験を行います。', de: 'Wir testen morgen.', en: 'We will test tomorrow.' }[options.language] ?? 'Test'
          if (options.language === 'en') {
            options.onEvent({ utteranceId: 'synthetic', text: 'We will test today.', isFinal: false, startMs: 0 })
          } else options.onEvent({ utteranceId: 'synthetic', text, isFinal: true, startMs: 0 })
        },
        async flush() {
          if (sent && options.language === 'en') options.onEvent({ utteranceId: 'synthetic', text: 'We will test tomorrow.', isFinal: true, startMs: 0 })
        }, async close() {},
      }
    },
    async translate(text, target) {
      if (text === '계속합니다.') return '続けます。'
      if (text.includes('끝')) return '報告の最後です。'
      if (text === 'We will test today.') return target === 'ja' ? '今日、試験を行います。' : 'Wir testen heute.'
      return { ja: '明日、試験を行います。', de: 'Wir testen morgen.', en: 'We will test tomorrow.' }[target] ?? 'Test' },
  },
})
app.server.listen(port, '127.0.0.1')
process.on('SIGTERM', () => app.close()); process.on('SIGINT', () => app.close())
