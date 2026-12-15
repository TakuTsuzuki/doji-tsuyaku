import { test, expect, type Page } from '@playwright/test'

async function syntheticMic(page: Page) {
 await page.addInitScript(() => {
  const Native = window.AudioContext
  window.AudioContext = class extends Native {
   constructor(options?: AudioContextOptions) { super({ ...options, sinkId: { type: 'none' } } as AudioContextOptions) }
   override createBufferSource() {
    const source = super.createBufferSource(), start = source.start.bind(source)
    source.start = (...args: Parameters<AudioBufferSourceNode['start']>) => {
     const data = source.buffer?.getChannelData(0)
     if (data && data.some(v => Math.abs(v) > 0.001)) (window as any).voiceBuffers = ((window as any).voiceBuffers ?? 0) + 1
     start(...args)
    }
    return source
   }
  }
  navigator.mediaDevices.getUserMedia = async () => {
   const context = new AudioContext({ sampleRate: 48000 }), source = context.createOscillator(), destination = context.createMediaStreamDestination()
   source.connect(destination); source.start(); await context.resume()
   const track = destination.stream.getAudioTracks()[0], stop = track.stop.bind(track)
   track.stop = () => { source.stop(); void context.close(); stop(); (window as any).micStopped = true }
   return destination.stream
  }
 })
}

test('three independent browsers share original voices and read Japanese, German and English', async ({ browser }) => {
 test.setTimeout(60000)
 const contexts = await Promise.all(['ja-JP', 'de-DE', 'en-US'].map(locale => browser.newContext({ locale })))
 const [host, german, english] = await Promise.all(contexts.map(c => c.newPage()))
 const errors: string[] = []
 for (const page of [host, german, english]) { page.on('pageerror', e => errors.push(e.message)); await syntheticMic(page) }
 try {
  await host.goto('/')
  await expect(host).toHaveTitle('同時通訳 — Multilingual meetings')
  await expect(host.getByRole('heading', { name: '同時通訳', exact: true })).toBeVisible()
  await host.getByLabel('表示名', { exact: true }).fill('Japan')
  await host.getByLabel('OpenAI APIキー', { exact: true }).fill('sk-test-key-never-sent-to-a-provider')
  await host.getByRole('button', { name: '会議を作成', exact: true }).click()
  await expect(host.getByRole('button', { name: 'マイクを開始', exact: true })).toBeEnabled()
  const url = await host.getByLabel('参加者を招待', { exact: true }).inputValue()
  expect(url).toContain('/#room=')
  expect(url).not.toContain('sk-')
  await expect(host.locator('canvas')).toBeVisible()
  await german.goto(url)
  await expect(german.locator('input[type=password]')).toHaveCount(0)
  await german.getByLabel('Ihr Name', { exact: true }).fill('Germany')
  await german.getByRole('button', { name: 'Meeting beitreten', exact: true }).click()
  await expect(german.getByText('Warten auf die Zulassung durch den Gastgeber.', { exact: true })).toBeVisible()
  await expect(german.getByRole('button', { name: 'Mikrofon starten', exact: true })).toBeDisabled()
  await host.locator('.room-person').filter({ hasText: 'Germany' }).getByRole('button', { name: '参加を許可' }).click()
  await english.goto(url)
  await english.getByLabel('Your name', { exact: true }).fill('India')
  await english.getByRole('button', { name: 'Join meeting', exact: true }).click()
  await host.locator('.room-person').filter({ hasText: 'India' }).getByRole('button', { name: '参加を許可' }).click()
  await german.getByLabel('Originalstimmen hören').check()
  await host.getByRole('button', { name: 'マイクを開始', exact: true }).click()
  await expect(german.locator('[data-speaker="Japan"] .room-translation')).toHaveText('Wir testen morgen.')
  await expect(german.locator('[data-speaker="Japan"] .room-original')).toContainText('明日、試験を行います。')
  await expect(english.locator('[data-speaker="Japan"] .room-translation')).toHaveText('We will test tomorrow.')
  await expect(host.locator('[data-speaker="Japan"] .room-translation')).toHaveText('明日、試験を行います。')
  await expect.poll(() => german.evaluate(() => (window as any).voiceBuffers ?? 0)).toBeGreaterThan(0)
  await host.getByRole('button', { name: 'マイクを停止', exact: true }).click()
  await expect(host.getByRole('button', { name: 'マイクを開始', exact: true })).toBeEnabled()
  await german.getByRole('button', { name: 'Mikrofon starten', exact: true }).click()
  await expect(host.locator('[data-speaker="Germany"] .room-translation')).toHaveText('明日、試験を行います。')
  await expect(german.locator('[data-speaker="Germany"] .room-original')).toHaveCount(0)
  await german.getByRole('button', { name: 'Mikrofon stoppen', exact: true }).click()
  await english.getByRole('button', { name: 'Start microphone', exact: true }).click()
  await expect(german.locator('[data-speaker="India"] .room-translation')).toHaveText('Wir testen morgen.')
  await english.getByRole('button', { name: 'Stop microphone', exact: true }).click()
  const readers = [
   { page: host, speaker: 'Japan', text: '明日、試験を行います。' },
   { page: german, speaker: 'Germany', text: 'Wir testen morgen.' },
   { page: english, speaker: 'India', text: 'We will test tomorrow.' },
  ]
  for (const reader of readers) {
   for (const speaker of readers) {
    const row = reader.page.locator(`[data-speaker="${speaker.speaker}"]`)
    await expect(row).toHaveCount(1)
    await expect(row.locator('.room-translation')).toHaveText(reader.text)
    if (reader === speaker) await expect(row.locator('.room-original')).toHaveCount(0)
    else await expect(row.locator('.room-original')).toContainText(speaker.text)
   }
  }
  const downloaded = english.waitForEvent('download')
  await english.getByRole('button', { name: 'Download transcript' }).click()
  expect((await downloaded).suggestedFilename()).toBe('同時通訳-transcript.txt')
  await host.screenshot({ path: 'verification/shared-room-ja.png', fullPage: true })
  await german.screenshot({ path: 'verification/shared-room-de.png', fullPage: true })
  await english.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => english.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await english.screenshot({ path: 'verification/shared-room-en-mobile.png', fullPage: true })
  // Reconnect with HttpOnly membership cookie, no API key re-entry and no automatic mic restart.
  english.on('dialog', dialog => dialog.accept())
  await english.reload()
  await english.getByRole('button', { name: 'Resume current meeting', exact: true }).click()
  await expect(english.getByRole('button', { name: 'Start microphone', exact: true })).toBeEnabled()
  await expect(english.locator('[data-speaker="Japan"] .room-translation')).toHaveText('We will test tomorrow.')
  host.once('dialog', dialog => dialog.accept())
  await host.getByRole('button', { name: '全員の会議を終了', exact: true }).click()
  await expect(german.getByText('Das Meeting wurde beendet.', { exact: true })).toBeVisible()
  await expect(english.getByText('The meeting has ended.', { exact: true })).toBeVisible()
  expect((await english.request.get('/api/room')).status()).toBe(401)
  expect(errors).toEqual([])
 } finally { await Promise.all(contexts.map(c => c.close())) }
})
