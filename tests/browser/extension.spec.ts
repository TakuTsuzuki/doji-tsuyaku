import { test, expect, chromium } from '@playwright/test'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Loads the unpacked Meet extension into Playwright's bundled Chromium (branded Chrome no longer accepts --load-extension).
// "Meet" is a local stand-in page served through request interception; no Google service is contacted.
const extension = resolve('extension')
/** Playwright's own Chromium if installed; otherwise the newest Chrome for Testing already in the cache (no download). */
function chromiumPath(): string | undefined {
  if (process.env.JIDO_TEST_CHROMIUM) return process.env.JIDO_TEST_CHROMIUM
  if (existsSync(chromium.executablePath())) return undefined
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))) : []
  for (const dir of dirs) {
    const bin = join(cache, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (existsSync(bin)) return bin
  }
  return undefined
}
const FAKE_MEET = `<!doctype html><meta charset="utf-8"><title>fake meet</title><script>
window.join = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
  window.videoTracks = stream.getVideoTracks().length
  const ctx = new AudioContext()
  const analyser = ctx.createAnalyser(); analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0
  ctx.createMediaStreamSource(stream).connect(analyser)
  // Level at a frequency (dB) and overall RMS of what Meet would transmit.
  window.level = hz => { const d = new Float32Array(analyser.frequencyBinCount); analyser.getFloatFrequencyData(d); const bin = Math.round(hz / (ctx.sampleRate / analyser.fftSize)); return Math.max(d[bin - 1], d[bin], d[bin + 1]) }
  window.rms = () => { const d = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(d); return Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length) }
  window.maxRms = async ms => { let m = 0; const end = performance.now() + ms; while (performance.now() < end) { m = Math.max(m, window.rms()); await new Promise(r => setTimeout(r, 20)) } return m }
}
</script>`
const WEB = `<!doctype html><meta charset="utf-8"><title>web</title><script>
window.statuses = []
addEventListener('message', e => { if (e.data?.ns === 'jido-ext' && e.data.dir === 'from-ext') window.statuses.push(e.data.msg) })
window.toExt = msg => postMessage({ ns: 'jido-ext', dir: 'to-ext', msg }, location.origin)
window.tone = (hz, seconds) => { // PCM16 24 kHz base64 chunks, like the relay sends
  const rate = 24000, chunk = 2400, out = []
  for (let start = 0; start < rate * seconds; start += chunk) {
    const pcm = new Int16Array(chunk); for (let i = 0; i < chunk; i++) pcm[i] = Math.round(Math.sin(2 * Math.PI * hz * (start + i) / rate) * 12000)
    let s = ''; for (const b of new Uint8Array(pcm.buffer)) s += String.fromCharCode(b); out.push(btoa(s))
  }
  return out
}
</script>`

test('Meet receives translated voice through the extension, and the raw mic is ducked while interpreting', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'jido-ext-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chromiumPath(),
    // Extensions need full Chromium's headless mode, not Playwright's headless shell.
    channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  })
  try {
    if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker')
    await context.route('https://meet.google.com/**', route => route.fulfill({ contentType: 'text/html', body: FAKE_MEET }))
    await context.route('http://127.0.0.1:8787/**', route => route.fulfill({ contentType: 'text/html', body: WEB }))
    const meet = await context.newPage()
    await meet.goto('https://meet.google.com/abc-defg-hij')
    const web = await context.newPage()
    await web.goto('http://127.0.0.1:8787/?solo=1')
    await expect.poll(() => web.evaluate(() => (window as any).statuses.some((s: any) => s.type === 'present'))).toBe(true)

    await meet.evaluate(() => (window as any).join())
    expect(await meet.evaluate(() => (window as any).videoTracks)).toBe(1)
    await web.evaluate(() => (window as any).toExt({ type: 'hello' }))
    await expect.poll(() => web.evaluate(() => (window as any).statuses.some((s: any) => s.type === 'status' && s.micHooked))).toBe(true)

    // Raw (fake) microphone reaches Meet before interpreting.
    const rawBefore = await meet.evaluate(() => (window as any).maxRms(2500))
    expect(rawBefore).toBeGreaterThan(0.01)

    // Interpreting: duck the raw mic and stream a 3 kHz "translation".
    await web.evaluate(() => { const w = window as any; w.toExt({ type: 'duck', on: true }); for (const pcm of w.tone(3000, 2)) w.toExt({ type: 'pcm', pcm, rate: 24000 }) })
    await meet.waitForTimeout(600)
    const toneLevel = await meet.evaluate(() => (window as any).level(3000))
    const offLevel = await meet.evaluate(() => (window as any).level(5000))
    expect(toneLevel).toBeGreaterThan(-45)
    expect(toneLevel - offLevel).toBeGreaterThan(30)
    await meet.waitForTimeout(2000) // let the tone finish
    const rawDucked = await meet.evaluate(() => (window as any).maxRms(2500))
    expect(rawDucked).toBeLessThan(rawBefore / 10)

    // Closing the interpreter page must give the meeting its microphone back.
    await web.close()
    await meet.waitForTimeout(500)
    const rawRestored = await meet.evaluate(() => (window as any).maxRms(2500))
    expect(rawRestored).toBeGreaterThan(rawBefore / 3)
  } finally {
    await context.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
