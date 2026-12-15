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
  const preview = host.locator('[data-speaker="India"]')
  await expect(preview.locator('small')).toHaveText('速報訳 ·')
  await expect(preview.locator('.room-translation')).toHaveText('今日、試験を行います。')
  await expect(german.locator('[data-speaker="India"] .room-translation')).toHaveText('Wir testen heute.')
  await expect(english.locator('[data-speaker="India"] .room-translation')).toHaveText('We will test today.')
  await english.getByRole('button', { name: 'Stop microphone', exact: true }).click()
  await expect(german.locator('[data-speaker="India"] .room-translation')).toHaveText('Wir testen morgen.')
  await expect(preview.locator('small')).toHaveCount(0)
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

test('audio keeps flowing through 12000 and 12001 characters until an explicit stop', async ({ browser }) => {
 const page = await browser.newPage({ locale: 'ja-JP' })
 await syntheticMic(page)
 await page.goto('/')
 await page.getByLabel('表示名', { exact: true }).fill('研究チーム')
 await page.getByLabel('話す言語').selectOption('ko')
 await page.getByLabel('OpenAI APIキー', { exact: true }).fill('sk-test-key-never-sent-to-a-provider')
 await page.getByRole('button', { name: '会議を作成', exact: true }).click()
 await page.getByRole('button', { name: 'マイクを開始', exact: true }).click()
 const rows = page.getByRole('log').locator('article')
 await expect(rows).toHaveCount(2)
 await expect(rows.first().locator('.room-original')).toHaveText('측정 오차는 0.18 mm입니다. '.repeat(700).slice(0, 12000) + '끝입니다.')
 await expect(rows.first().locator('.room-translation')).toContainText('報告の最後です。')
 await expect(rows.last().locator('.room-translation')).toHaveText('続けます。')
 await expect(page.getByRole('alert')).toHaveCount(0)
 expect(await page.evaluate(() => !!(window as any).micStopped)).toBe(false)
 await page.getByRole('button', { name: 'マイクを停止', exact: true }).click()
 await expect.poll(() => page.evaluate(() => (window as any).micStopped)).toBe(true)
 await page.close()
})

test('short turns fit in the viewport and new subtitles respect the reading position', async ({ browser }) => {
 const page = await browser.newPage({ locale: 'ja-JP', viewport: { width: 1366, height: 768 } })
 const participants = ['葵', 'Lea', 'Mira'].map((name, i) => ({
  id: String(i), name, spoken: ['ja', 'de', 'en'][i], reading: ['ja', 'de', 'en'][i],
  host: !i, approved: true, online: true, speaking: false,
 }))
 const lines = [
  ['では、展示会の準備状況を確認しましょう。'],
  ['会場はもう決まりましたか？', 'Steht der Veranstaltungsort schon fest?'],
  ['駅前のホールを押さえました。', 'I booked the hall by the station.'],
  ['何人ほど入れますか？'],
  ['着席で80人です。', 'Wir haben 80 Sitzplätze.'],
  ['今の申し込みは52人です。', 'We have 52 registrations so far.'],
  ['それなら少し余裕がありますね。'],
  ['受付は何時からですか？', 'Wann beginnt der Einlass?'],
  ['午前9時に開ける予定です。', 'We plan to open at nine.'],
  ['機材の確認はその前に済ませたいです。'],
  ['8時から会場に入れます。', 'Wir können ab acht in den Saal.'],
  ['私も8時に行きます。', 'I’ll be there at eight too.'],
  ['受付は私が担当します。'],
  ['名札は私が用意します。', 'Ich kümmere mich um die Namensschilder.'],
  ['参加者リストはいつ必要ですか？', 'When do you need the guest list?'],
  ['金曜日までに確定させましょう。'],
  ['分かりました。', 'Alles klar.'],
  ['変更があれば連絡します。', 'I’ll let you know if anything changes.'],
  ['次の打ち合わせはいつにしますか？'],
  ['火曜日なら空いています。', 'Am Dienstag habe ich Zeit.'],
  ['午後3時はいかがですか？', 'How about 3 pm?'],
  ['はい、その時間でお願いします。'],
  ['では会議室を予約します。', 'Dann reserviere ich den Raum.'],
  ['資料は私が送ります。', 'I’ll send the slides.'],
 ]
 const turn = (i: number) => {
  const speaker = participants[i % 3], [ja, original] = lines[(i + 12) % lines.length]
  return { id: String(i), participantId: speaker.id, name: speaker.name, lang: speaker.spoken,
   text: original || ja, translations: original ? { ja } : {}, targets: original ? ['ja'] : [],
   final: true, at: new Date(2026, 0, 1, 10, 0, i * 5).getTime() }
 }
 let sendTurn!: (i: number, text?: string) => void
 await page.routeWebSocket('**/api/room-socket', ws => {
  sendTurn = (i, text) => ws.send(JSON.stringify({ type: 'segment', segment: text ? { ...turn(i), text } : turn(i) }))
  ws.send(JSON.stringify({ type: 'state', state: {
   id: 'meeting', self: '0', participants, segments: Array.from({ length: 60 }, (_, i) => turn(i)),
   expiresAt: new Date(2026, 0, 1, 11).getTime(), audioSeconds: 300, maxAudioSeconds: 10800, invite: 'example',
  } }))
 })
 await page.goto('/')
 await page.getByLabel('表示名', { exact: true }).fill('葵')
 await page.getByLabel('OpenAI APIキー', { exact: true }).fill('sk-test-key-never-sent-to-a-provider')
 await page.getByRole('button', { name: '会議を作成', exact: true }).click()
 const log = page.getByRole('log')
 await expect(log.locator('article')).toHaveCount(60)
 const visible = () => log.evaluate(el => {
  const box = el.getBoundingClientRect()
  return Array.from(el.querySelectorAll('article')).filter(row => {
   const r = row.getBoundingClientRect()
   return r.top >= Math.max(0, box.top) - 1 && r.bottom <= Math.min(innerHeight, box.bottom) + 1
  }).length
 })
 const atBottom = () => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2)
 await expect.poll(atBottom).toBe(true)
 await page.screenshot({ path: 'verification/reading-desktop.png' })
 console.log('Desktop complete turns:', await visible())
 expect(await visible()).toBeGreaterThanOrEqual(18)
 await log.evaluate(el => { el.scrollTop -= 65 })
 const latest = page.getByRole('button', { name: /最新へ/ })
 await expect(latest).toBeVisible()
 const position = await log.evaluate(el => el.scrollTop)
 sendTurn(60)
 await expect(log.locator('article')).toHaveCount(61)
 expect(await log.evaluate(el => el.scrollTop)).toBe(position)
 await latest.click()
 await expect.poll(atBottom).toBe(true)
 await page.setViewportSize({ width: 390, height: 844 })
 await expect.poll(atBottom).toBe(true)
 await page.screenshot({ path: 'verification/reading-mobile.png' })
 console.log('Mobile complete turns:', await visible())
 expect(await visible()).toBeGreaterThanOrEqual(10)
 await page.getByRole('button', { name: '参加者・設定' }).click()
 await expect(page.getByLabel('読む言語')).toBeVisible()
 await expect(page.locator('canvas')).toBeVisible()
 await page.getByRole('button', { name: '会話', exact: true }).click()
 await expect.poll(atBottom).toBe(true)
 const originals = page.getByLabel('原文', { exact: true })
 await originals.uncheck()
 await expect(log.locator('.room-original')).toHaveCount(0)
 await expect(log.locator('.room-translation')).toHaveCount(61)
 await originals.check()
 await expect(log.locator('.room-original')).toHaveCount(40)
 const long = 'スクロールして全文を確認できる'.repeat(80)
 sendTurn(63, long)
 await expect(log.locator('article').last().locator('.room-translation')).toHaveText(long)
 await expect.poll(atBottom).toBe(true)
 expect(await log.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
 await page.close()
})

test('long technical turns keep their translation in view and preserve reading position', async ({ browser }) => {
 const source = [
  'We compared the prototype and the reference sensor under the same conditions. The average difference was 0.18 mm, but the largest deviation appeared only after the enclosure warmed up.',
  'The sample size is still too small to conclude that the change is significant. Please keep the raw measurements and do not round the values before calculating the confidence interval.',
  'For the next review, we need to separate calibration drift from random noise. The two instruments were calibrated on different days, and the clock on the second unit was 250 ms behind.',
  'Please do not change the acceptance threshold yet. We will decide whether to update the design once both teams reproduce the result independently.',
 ].join(' ')
 const translation = '試作機と基準センサーを同じ条件で比較しました。平均差は0.18 mmでしたが、最大のずれが出たのは筐体が温まった後だけです。標本数が少ないため、有意差があるとはまだ言えません。生の測定値を残し、信頼区間の計算前に数値を丸めないでください。次回は校正のずれとランダムノイズを切り分けます。2台の校正日は異なり、2台目の時計は250 ms遅れていました。合否の基準はまだ変えません。両チームが独立に再現できた段階で設計変更を判断します。'
 const turn = (i: number, n = 1) => ({
  id: String(i), participantId: 'b', name: 'Alex', lang: 'en', text: source.repeat(n),
  translations: { ja: '第' + i + '報　' + translation.repeat(n) }, targets: ['ja'], final: true, at: new Date(2026, 0, 1, 10, i).getTime(),
 })
 for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  const page = await browser.newPage({ locale: 'ja-JP', viewport })
  // This layout fixture does not create live sessions or consume the per-client room quota.
  await page.route('**/api/session', route => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/rooms', route => route.fulfill({ json: { ok: true } }))
  let send!: (turn: object) => void
  await page.routeWebSocket('**/api/room-socket', ws => {
   send = segment => ws.send(JSON.stringify({ type: 'segment', segment }))
   ws.send(JSON.stringify({ type: 'state', state: {
    id: 'meeting', self: 'a', participants: ['a', 'b'].map((id, i) => ({
     id, name: i ? 'Alex' : '葵', spoken: i ? 'en' : 'ja', reading: 'ja', host: !i, approved: true, online: true, speaking: false,
    })), segments: Array.from({ length: 12 }, (_, i) => turn(i)), expiresAt: Date.now() + 300000, audioSeconds: 300, maxAudioSeconds: 10800,
   } }))
  })
  await page.goto('/')
  await page.getByLabel('表示名', { exact: true }).fill('葵')
  await page.getByLabel('OpenAI APIキー', { exact: true }).fill('sk-test-key-never-sent-to-a-provider')
  await page.getByRole('button', { name: '会議を作成', exact: true }).click()
  const log = page.getByRole('log'), rows = log.locator('article')
  await expect(rows).toHaveCount(12)
  const long = turn(12, 6)
  for (let length = 100; length < long.text.length; length += 100)
   send({ ...long, text: long.text.slice(0, length), final: false, translations: {} })
  send({ ...long, translations: {} })
  await expect(rows.last().locator('.room-original')).toHaveText(long.text)
  send(long)
  await expect(rows).toHaveCount(13)
  await expect(rows.last().locator('.room-translation')).toHaveText(long.translations.ja)
  const firstLine = () => log.evaluate(el => {
   const range = document.createRange()
   range.selectNodeContents(el.querySelector('article:last-child .room-translation')!)
   const line = range.getClientRects()[0], box = el.getBoundingClientRect()
   return Math.round(line.top - box.top)
  })
  console.log(viewport.width, long.text.length, long.translations.ja.length, 'first translated line relative to log', await firstLine())
  await page.screenshot({ path: 'verification/long-turn-' + viewport.width + '.png' })
  expect(await firstLine()).toBeGreaterThanOrEqual(0)
  expect(await firstLine()).toBeLessThan(100)
  const latest = page.getByRole('button', { name: /最新へ/ })
  await expect(latest).toBeVisible()
  const translationRow = rows.nth(12).locator('.room-translation')
  const rowTop = () => translationRow.evaluate(el => el.getBoundingClientRect().top)
  const before = await rowTop()
  send(turn(13))
  await expect(rows).toHaveCount(14)
  expect(await rowTop()).toBeCloseTo(before, 0)
  await latest.click()
  const atBottom = () => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2)
  await expect.poll(atBottom).toBe(true)
  const next = turn(14, 6)
  send({ ...next, translations: {} })
  send({ ...turn(15), final: false, translations: {} })
  await expect(rows).toHaveCount(16)
  send(next)
  await expect(rows.nth(14).locator('.room-translation')).toHaveText(next.translations.ja)
  await expect(latest).toBeVisible()
  expect(Math.abs(await rows.nth(14).evaluate(el => el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top))).toBeLessThan(2)
  await log.evaluate(el => { el.scrollTop = 100 })
  send(turn(15, 4))
  await expect(rows.last().locator('.room-translation')).toHaveText(turn(15, 4).translations.ja)
  expect(await log.evaluate(el => el.scrollTop)).toBe(100)
  await latest.click()
  await expect.poll(atBottom).toBe(true)
  expect(await log.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.close()
 }
})
