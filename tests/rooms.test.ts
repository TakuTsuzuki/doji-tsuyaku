import { afterEach, describe, expect, it, vi } from 'vitest'
import { preview, windows } from '../src/main/browser/translationWindows'
import { access, type Access } from '../src/main/browser/access'
import { Rooms, type RoomProvider } from '../src/main/browser/rooms'
import type { SttEvent, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'
import type { Profile, RoomEvent } from '../src/shared/browser/rooms'
import { parseRoomCommand } from '../src/shared/browser/rooms'
import type { Lang } from '../src/shared/types'

const cleanups: (() => void)[] = []
afterEach(() => { for (const close of cleanups.splice(0)) close(); vi.useRealTimers() })
const profile = (name: string, spoken: Lang, reading = spoken): Profile => ({ name, spoken, reading })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
function fixture(overrides: Partial<RoomProvider> = {}) {
  const captures: { options: SttSessionOptions; key: string; signal: AbortSignal; sendAudio: ReturnType<typeof vi.fn>; flush: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = []
  const translations: { text: string; target: Lang; key: string; signal: AbortSignal }[] = []
  const api: RoomProvider = {
    async start(options) {
      const current = access()
      const capture = { options, key: current.key, signal: current.abort.signal, sendAudio: vi.fn(() => { expect(access().key).toBe(current.key) }), flush: vi.fn(async () => {}), close: vi.fn(async () => {}) }
      captures.push(capture)
      return capture
    },
    async translate(text, target, signal) { translations.push({ text, target, signal, key: access().key }); return `${target}: ${text}` },
    ...overrides,
  }
  const rooms = new Rooms(api)
  cleanups.push(() => rooms.close())
  const owner: Access = { key: 'sk-host-test-only', expiresAt: Date.now() + 8 * 3600_000, abort: new AbortController(), sockets: new Set() }
  const host = rooms.create(owner, profile('A', 'ja'))
  const events: RoomEvent[] = []
  const detachHost = rooms.connect(host, event => events.push(structuredClone(event)), vi.fn())
  const join = (value: Profile) => rooms.join(rooms.state(host).invite!, value)
  const approve = (member: ReturnType<typeof join>) => rooms.command(host, { type: 'approve', participantId: member.id })
  const emit = (capture: number, text: string, utteranceId = 'turn', isFinal = true) => captures[capture].options.onEvent({ utteranceId, text, isFinal, startMs: 0, endMs: 100 } satisfies SttEvent)
  const settle = () => host.room.queue
  return { api, rooms, owner, host, events, captures, translations, detachHost, join, approve, emit, settle }
}

describe('shared room authority and multilingual delivery', () => {
  it('withholds history and microphone access until approval, and never serializes credentials to guests', async () => {
    const f = fixture(), guest = f.join(profile('B', 'de'))
    const received: RoomEvent[] = []
    f.rooms.connect(guest, event => received.push(structuredClone(event)), vi.fn())
    await expect(f.rooms.command(guest, { type: 'start' })).rejects.toThrow('approval-required')
    await f.rooms.command(f.host, { type: 'start' }); f.emit(0, 'private before approval'); await f.settle()
    expect(f.rooms.state(guest).segments).toEqual([])
    expect(received.some(e => e.type === 'segment')).toBe(false)
    await f.approve(guest)
    const state = f.rooms.state(guest)
    expect(state.segments).toHaveLength(1)
    expect(state.invite).toBeUndefined()
    expect(JSON.stringify(state)).not.toContain(f.owner.key)
    expect(JSON.stringify(state)).not.toContain(guest.token)
    await f.rooms.command(guest, { type: 'start' })
    expect(f.captures[1].key).toBe(f.owner.key)
  })

  it('routes Japanese, German and English originals plus one translation per distinct reading language', async () => {
    const f = fixture(), german = f.join(profile('B', 'de')), english = f.join(profile('C', 'en')), secondGerman = f.join(profile('D', 'en', 'de'))
    for (const guest of [german, english, secondGerman]) await f.approve(guest)
    for (const participant of [f.host, german, english]) await f.rooms.command(participant, { type: 'start' })
    f.emit(0, '速報', 'ja', false)
    expect(f.translations).toEqual([])
    f.emit(0, 'こんにちは', 'ja'); f.emit(1, 'Guten Tag', 'de'); f.emit(2, 'Hello', 'en')
    f.emit(2, 'Hello', 'en') // A duplicate provider final must not incur another translation.
    await f.settle()
    expect(f.translations).toHaveLength(6)
    expect(f.translations.every(call => call.key === f.owner.key)).toBe(true)
    const rows = f.rooms.state(german).segments
    expect(rows).toHaveLength(3)
    expect(rows.map(row => [row.lang, row.text, Object.keys(row.translations).sort()])).toEqual([
      ['ja', 'こんにちは', ['de', 'en']], ['de', 'Guten Tag', ['en', 'ja']], ['en', 'Hello', ['de', 'ja']],
    ])
    expect(new Set(rows.map(row => row.participantId))).toEqual(new Set([f.host.id, german.id, english.id]))
  })

  it('previews clauses, revises a number on the same row, and deduplicates equal updates', async () => {
    const f = fixture()
    await f.approve(f.join(profile('B', 'de')))
    await f.approve(f.join(profile('C', 'en')))
    await f.rooms.command(f.host, { type: 'start' })
    f.emit(0, '測定値は0.1', 'a', false)
    await f.settle()
    expect(f.translations).toHaveLength(0)
    const first = '測定値は0.18 mmです。'
    f.emit(0, first + 'ただし', 'a', false)
    await f.settle()
    const id = f.rooms.state(f.host).segments[0].id
    expect(f.rooms.state(f.host).segments).toMatchObject([{ final: false, translations: { en: 'en: ' + first, de: 'de: ' + first } }])
    f.emit(0, first + 'ただし室温', 'a', false)
    await f.settle()
    expect(f.translations).toHaveLength(2)
    const extended = first + 'ただし室温の場合だけです。'
    f.emit(0, extended, 'a', false)
    await f.settle()
    expect(f.rooms.state(f.host).segments[0].translations.de).toBe('de: ' + extended)
    const corrected = extended.replace('0.18', '0.08')
    f.emit(0, corrected, 'a'); f.emit(0, corrected, 'a')
    await f.settle()
    expect(f.rooms.state(f.host).segments).toMatchObject([{ id, text: corrected, final: true, pending: [], translations: { en: 'en: ' + corrected, de: 'de: ' + corrected } }])
    expect(f.translations).toHaveLength(6)
    expect(f.host.room.characters).toBe(corrected.length)
  })

  it('uses a following clause across a live commit to revise the previous translation in place', async () => {
    const f = fixture({ translate: async (text, _lang, _signal, context) => {
      if (text === 'The bank.') return context.includes('river') ? '川岸。' : '銀行。'
      return '川のそばです。'
    } })
    const speaker = f.join(profile('B', 'en'))
    await f.approve(speaker); await f.rooms.command(speaker, { type: 'start' })
    f.emit(0, 'The bank.', 'a', false); await f.settle()
    f.emit(0, 'The bank.', 'a'); await f.settle()
    expect(f.rooms.state(f.host).segments[0].translations.ja).toBe('銀行。')
    f.emit(0, 'By the river.', 'b', false); await f.settle()
    expect(f.rooms.state(f.host).segments.map(s => s.translations.ja)).toEqual(['川岸。', '川のそばです。'])
  })

  it('does not publish an obsolete delayed preview or keep it on final failure', async () => {
    const answer = deferred<string>(), signals: AbortSignal[] = []
    const f = fixture({ translate: async (text, _, signal) => {
      signals.push(signal)
      if (text === '古い。') return answer.promise
      if (text === '失敗。') throw new Error('failed')
      return 'correct'
    } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    f.emit(0, '古い。', 'a', false)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    f.emit(0, '新しい。', 'a')
    expect(signals[0].aborted).toBe(true)
    answer.resolve('obsolete'); await f.settle()
    expect(JSON.stringify(f.events)).not.toContain('obsolete')
    expect(f.rooms.state(f.host).segments[0].translations.de).toBe('correct')
    f.emit(0, '仮。', 'b', false); await f.settle()
    f.emit(0, '失敗。', 'b'); await f.settle()
    expect(f.rooms.state(f.host).segments[1]).toMatchObject({ failed: true, pending: [], translations: {} })
    expect(f.rooms.state(f.host).segments[1].translations.de).toBeUndefined()
  })

  it('retracts a discarded draft and does not pay twice for an unchanged in-flight final', async () => {
    const answer = deferred<string>(), calls: string[] = []
    const f = fixture({ translate: async text => { calls.push(text); return answer.promise } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    f.emit(0, '測定中。', 'a', false)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    f.emit(0, '測定中。', 'a')
    answer.resolve('Messung läuft.'); await f.settle()
    expect(calls).toHaveLength(1)
    expect(f.rooms.state(f.host).segments[0].translations.de).toBe('Messung läuft.')
    f.emit(0, '推測。', 'b', false); await f.settle()
    f.emit(0, '', 'b'); await f.settle()
    expect(f.rooms.state(f.host).segments).toHaveLength(1)
    expect(f.events.at(-1)).toMatchObject({ type: 'state', state: { segments: [{ text: '測定中。' }] } })
  })

  it('coalesces a fast speaker and aborts unfinished previews on cancel', async () => {
    const answer = deferred<string>(), signals: AbortSignal[] = []
    const f = fixture({ translate: async (_text, _target, signal) => { signals.push(signal); return answer.promise } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    f.emit(0, '説明。', 'a', false)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    for (let i = 2; i <= 100; i++) f.emit(0, '説明。'.repeat(i), 'a', false)
    expect(f.host.room.pending).toBe(1)
    await f.rooms.command(f.host, { type: 'cancel' })
    expect(signals[0].aborted).toBe(true)
    answer.resolve('discard'); await f.settle()
    expect(signals).toHaveLength(1)
    expect(f.rooms.state(f.host).segments[0].translations.de).toBeUndefined()
  })

  it('keeps the same microphone and both translations beyond 12000 units and into the next turn', async () => {
    const f = fixture()
    const speaker = f.join(profile('Researcher', 'en')), german = f.join(profile('Reviewer', 'de'))
    for (const member of [speaker, german]) await f.approve(member)
    await f.rooms.command(speaker, { type: 'start' })
    const text = 'The measured offset is 0.18 mm, not 1.8 mm. '.repeat(300).slice(0, 11992) + 'END-2026'
    expect(text).toHaveLength(12000)
    for (let n = 100; n < text.length; n += 100) f.emit(0, text.slice(0, n), 'report', false)
    f.emit(0, text, 'report', false)
    await f.settle()
    for (const target of ['de', 'ja']) {
      const calls = f.translations.filter(t => t.target === target)
      expect(calls.map(c => c.text).join('')).toBe(preview(text))
      expect(calls.every(c => c.text.length <= 640)).toBe(true)
    }
    const count = f.translations.length
    f.emit(0, text + 'x', 'report', false)
    const final = text + 'x. The final result is 0.08 mm.'
    f.emit(0, final, 'report')
    await f.settle()
    expect(f.translations.length - count).toBeLessThanOrEqual(6)
    for (const member of [f.host, speaker, german]) {
      const rows = f.rooms.state(member).segments
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ text: final, final: true, pending: [] })
      expect(rows[0].translations.ja?.replaceAll('ja: ', '')).toBe(final)
      expect(rows[0].translations.de?.replaceAll(' de: ', '').slice(4)).toBe(final)
    }
    expect(f.captures[0].signal.aborted).toBe(false)
    await f.rooms.command(speaker, { type: 'audio', pcm: Buffer.alloc(4800).toString('base64') })
    expect(f.captures[0].sendAudio).toHaveBeenCalledOnce()
    f.emit(0, 'Still recording.', 'next')
    await f.settle()
    expect(f.rooms.state(speaker).segments[1].translations).toEqual({ de: 'de: Still recording.', ja: 'ja: Still recording.' })
    expect(speaker.speaking).toBe(true)
  })

  it('preserves unpunctuated text, numbers and supplementary characters at window edges', () => {
    expect(preview('The value is 0.18')).toBe('')
    expect(preview('Wir messen den Abstand, aber')).toBe('Wir messen den Abstand,')
    expect(preview('次'.repeat(50))).toHaveLength(48)
    expect(preview('long unpunctuated speech '.repeat(8)).length).toBeGreaterThan(100)
    const text = '次'.repeat(639) + '🔬' + '語'.repeat(16000)
    const parts = windows(text, '', '')
    expect(parts.every(p => !/[\uD800-\uDBFF]$/.test(p.text))).toBe(true)
    expect(parts.map(p => p.text).join('')).toBe(text)
  })

  it('charges finalized characters once and retains the aggregate room limit', async () => {
    const f = fixture()
    await f.rooms.command(f.host, { type: 'start' })
    for (const n of [59999, 60000]) f.emit(0, '字'.repeat(n), 'a', false)
    f.emit(0, '字'.repeat(60000), 'a')
    expect(f.host.speaking).toBe(true)
    f.emit(0, '次', 'b')
    expect(f.events.at(-1)).toEqual({ type: 'ended', reason: 'text-limit' })
  })

  it('binds host controls to the membership room and strips forged profile authority', async () => {
    const f = fixture(), guest = f.join(profile('B', 'de'))
    const otherOwner: Access = { ...f.owner, key: 'sk-other-owner', abort: new AbortController(), sockets: new Set() }
    const other = f.rooms.create(otherOwner, profile('Other', 'en'))
    const foreign = f.rooms.join(f.rooms.state(other).invite!, profile('Foreign', 'en'))
    for (const type of ['approve', 'remove'] as const) {
      await expect(f.rooms.command(f.host, { type, participantId: foreign.id })).rejects.toThrow('invalid-participant')
      await expect(f.rooms.command(guest, { type, participantId: f.host.id })).rejects.toThrow('host-only')
    }
    await expect(f.rooms.command(guest, { type: 'end' })).rejects.toThrow('host-only')
    await expect(f.rooms.command(guest, { type: 'rotate' })).rejects.toThrow('host-only')
    const command = parseRoomCommand({ type: 'profile', profile: { ...profile('Renamed', 'de'), host: true, approved: true, token: f.host.token, room: other.room.id } })
    await f.rooms.command(guest, command)
    expect(guest.host).toBe(false); expect(guest.approved).toBe(false)
    expect(f.rooms.state(guest).id).toBe(f.rooms.state(f.host).id)
    expect(f.rooms.get(foreign.token)).toBe(foreign)
  })

  it('rotates the invite and revokes a removed member without ending other participants', async () => {
    const f = fixture(), guest = f.join(profile('B', 'de')), oldInvite = f.rooms.state(f.host).invite!
    await f.rooms.command(f.host, { type: 'rotate' })
    expect(() => f.rooms.join(oldInvite, profile('Old', 'en'))).toThrow('room-unavailable')
    expect(f.join(profile('New', 'en'))).toBeDefined()
    await f.approve(guest); await f.rooms.command(guest, { type: 'start' })
    await f.rooms.command(f.host, { type: 'remove', participantId: guest.id })
    expect(f.rooms.get(guest.token)).toBeUndefined()
    expect(f.captures[0].signal.aborted).toBe(true)
    f.emit(0, 'late after removal')
    expect(f.rooms.state(f.host).segments).toEqual([])
    await expect(f.rooms.command(guest, { type: 'start' })).rejects.toThrow('room-unavailable')
    expect(f.rooms.get(f.host.token)).toBe(f.host)
  })
})

describe('room cancellation and spending bounds', () => {
  it('fences cancelled callbacks and gives same-millisecond capture restarts distinct utterance identities', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    const f = fixture()
    await f.rooms.command(f.host, { type: 'start' }); f.emit(0, 'first'); await f.settle()
    await f.rooms.command(f.host, { type: 'cancel' })
    f.emit(0, 'late old capture', 'late')
    await f.rooms.command(f.host, { type: 'start' }); f.emit(1, 'second'); await f.settle()
    const rows = f.rooms.state(f.host).segments
    expect(rows.map(row => row.text)).toEqual(['first', 'second'])
    expect(new Set(rows.map(row => row.id)).size).toBe(2)
    expect(f.captures[0].signal.aborted).toBe(true)
    expect(f.captures[1].signal.aborted).toBe(false)
  })

  it('closes a provider that becomes ready after cancellation without restoring the microphone', async () => {
    const ready = deferred<Awaited<ReturnType<RoomProvider['start']>>>(), close = vi.fn(async () => {})
    const f = fixture({ start: () => ready.promise })
    const start = f.rooms.command(f.host, { type: 'start' })
    await f.rooms.command(f.host, { type: 'cancel' })
    ready.resolve({ sendAudio: vi.fn(), close })
    await start
    expect(close).toHaveBeenCalledOnce()
    expect(f.events.some(e => e.type === 'ready')).toBe(false)
    expect(f.rooms.state(f.host).participants[0].speaking).toBe(false)
  })

  it('aborts translation and suppresses late output after the host ends the room', async () => {
    const answer = deferred<string>(); let signal: AbortSignal | undefined
    const f = fixture({ translate: (_text, _target, abort) => { signal = abort; return answer.promise } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' }); f.emit(0, 'before end')
    await vi.waitFor(() => expect(signal).toBeDefined())
    await f.rooms.command(f.host, { type: 'end' })
    const count = f.events.length
    answer.resolve('late answer'); await f.settle(); f.emit(0, 'late source', 'late')
    expect(signal!.aborted).toBe(true)
    expect(f.events).toHaveLength(count)
    expect(f.rooms.get(f.host.token)).toBeUndefined()
    expect(f.owner.abort.signal.aborted).toBe(false) // Ending one room does not log the owner out.
  })

  it('keeps the final flushed utterance and its translation when the microphone finishes', async () => {
    const f = fixture(); await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    f.captures[0].flush.mockImplementation(async () => { f.emit(0, 'last words') })
    await f.rooms.command(f.host, { type: 'finish' }); await f.settle()
    expect(f.rooms.state(f.host).segments).toMatchObject([{ text: 'last words', final: true, translations: { de: 'de: last words' } }])
    expect(f.captures[0].signal.aborted).toBe(true)
    expect(f.events.some(event => event.type === 'stopped')).toBe(true)
    expect(f.events.some(event => event.type === 'error')).toBe(false)
  })

  it('stops all microphones on host disconnect and starts no queued translations until a new request after reconnect', async () => {
    const answer = deferred<string>(), calls: string[] = []
    const f = fixture({ translate: (text, _target) => { calls.push(text); return answer.promise } })
    const guest = f.join(profile('B', 'de')); await f.approve(guest)
    await f.rooms.command(f.host, { type: 'start' }); await f.rooms.command(guest, { type: 'start' })
    f.emit(0, 'running one', 'one'); f.emit(0, 'running two', 'two'); f.emit(1, 'running three', 'three'); f.emit(1, 'queued', 'four')
    await vi.waitFor(() => expect(calls).toEqual(['running one', 'running two', 'running three']))
    f.detachHost()
    expect(f.captures.every(capture => capture.signal.aborted)).toBe(true)
    await expect(f.rooms.command(guest, { type: 'start' })).rejects.toThrow('host-offline')
    answer.resolve('finished in flight'); await f.settle()
    expect(calls).toEqual(['running one', 'running two', 'running three'])
    f.rooms.connect(f.host, () => {}, vi.fn())
    expect(f.rooms.state(f.host).participants.every(person => !person.speaking)).toBe(true)
    await f.rooms.command(guest, { type: 'start' })
    expect(f.captures).toHaveLength(3)
  })

  it('expires a room at its exact deadline and also revokes it immediately on owner logout', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    const f = fixture(); await f.rooms.command(f.host, { type: 'start' })
    vi.setSystemTime(f.rooms.state(f.host).expiresAt); f.rooms.sweep()
    expect(f.rooms.get(f.host.token)).toBeUndefined()
    expect(f.captures[0].signal.aborted).toBe(true)
    const next = f.rooms.create(f.owner, profile('Next', 'ja'))
    f.owner.abort.abort()
    expect(f.rooms.get(next.token)).toBeUndefined()
  })

  it('bounds participant count and capture restart frequency before provider creation', async () => {
    const f = fixture()
    for (let i = 0; i < 7; i++) f.join(profile(`guest-${i}`, 'en'))
    expect(() => f.join(profile('overflow', 'en'))).toThrow('room-full')
    for (let i = 0; i < 10; i++) { await f.rooms.command(f.host, { type: 'start' }); await f.rooms.command(f.host, { type: 'cancel' }) }
    await expect(f.rooms.command(f.host, { type: 'start' })).rejects.toThrow('start-limit')
    expect(f.captures).toHaveLength(10)
  })

  it('rejects malformed PCM and stops a sender exceeding the real-time audio budget', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    const f = fixture(); await f.rooms.command(f.host, { type: 'start' })
    await expect(f.rooms.command(f.host, { type: 'audio', pcm: Buffer.alloc(2).toString('base64') })).rejects.toThrow('invalid-pcm')
    const pcm = Buffer.alloc(9600).toString('base64')
    for (let i = 0; i < 20; i++) await f.rooms.command(f.host, { type: 'audio', pcm })
    expect(f.captures[0].sendAudio).toHaveBeenCalledTimes(20)
    await expect(f.rooms.command(f.host, { type: 'audio', pcm })).rejects.toThrow('audio-rate-limit')
    expect(f.captures[0].signal.aborted).toBe(true)
  })

  it('replenishes microphone pacing credit at the input sample rate', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    const f = fixture(); await f.rooms.command(f.host, { type: 'start' })
    const pcm = Buffer.alloc(9600).toString('base64')
    for (let i = 0; i < 20; i++) await f.rooms.command(f.host, { type: 'audio', pcm })
    vi.setSystemTime(Date.now() + 100)
    await f.rooms.command(f.host, { type: 'audio', pcm })
    expect(f.captures[0].sendAudio).toHaveBeenCalledTimes(21)
    expect(f.captures[0].signal.aborted).toBe(false)
  })

  it('does not bank idle time into a large audio burst', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    const f = fixture(); await f.rooms.command(f.host, { type: 'start' })
    vi.setSystemTime(Date.now() + 30000)
    const pcm = Buffer.alloc(9600).toString('base64')
    for (let i = 0; i < 20; i++) await f.rooms.command(f.host, { type: 'audio', pcm })
    await expect(f.rooms.command(f.host, { type: 'audio', pcm })).rejects.toThrow('audio-rate-limit')
    expect(f.captures[0].sendAudio).toHaveBeenCalledTimes(20)
  })

  it('shares raw voice only with approved peers and preserves the original sender identity', async () => {
    const f = fixture(), guest = f.join(profile('B', 'de')), waiting = f.join(profile('Waiting', 'en'))
    const approvedEvents: RoomEvent[] = [], waitingEvents: RoomEvent[] = []
    f.rooms.connect(guest, e => approvedEvents.push(e), vi.fn()); f.rooms.connect(waiting, e => waitingEvents.push(e), vi.fn())
    await f.approve(guest); await f.rooms.command(f.host, { type: 'start' })
    await f.rooms.command(f.host, { type: 'audio', pcm: Buffer.alloc(4800).toString('base64') })
    expect(approvedEvents.find(e => e.type === 'voice')).toMatchObject({ type: 'voice', participantId: f.host.id })
    expect(waitingEvents.some(e => e.type === 'voice')).toBe(false)
    expect(f.events.some(e => e.type === 'voice')).toBe(false)
  })

  it('bounds queued translation work and marks overload instead of silently leaving an unfinished translation', async () => {
    const answer = deferred<string>(), calls: string[] = []
    const f = fixture({ translate: text => { calls.push(text); return answer.promise } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    for (let i = 0; i < 25; i++) f.emit(0, `turn-${i}`, String(i))
    expect(f.rooms.state(f.host).segments.filter(segment => segment.failed)).toHaveLength(5)
    answer.resolve('translated'); await f.settle()
    expect(calls).toHaveLength(20)
  })

  it('does not resurrect an evicted turn when its translation completes late', async () => {
    const answer = deferred<string>(), calls: string[] = []
    const f = fixture({ translate: text => { calls.push(text); return answer.promise } })
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(f.host, { type: 'start' })
    f.emit(0, 'old', 'old')
    await vi.waitFor(() => expect(calls).toEqual(['old']))
    const oldId = f.rooms.state(f.host).segments[0].id
    for (let i = 0; i < 21; i++) f.emit(0, 'x'.repeat(10000), `new-${i}`, false)
    expect(f.rooms.state(f.host).segments.some(s => s.id === oldId)).toBe(false)
    f.events.length = 0
    answer.resolve('translated'); await f.settle()
    expect(f.events.some(e => e.type === 'segment' && e.segment.id === oldId)).toBe(false)
  })

  it('bounds original-only history even before translations complete', async () => {
    const f = fixture(); await f.rooms.command(f.host, { type: 'start' })
    for (let i = 0; i < 25; i++) f.emit(0, 'x'.repeat(10000), String(i), false)
    const rows = f.rooms.state(f.host).segments
    expect(rows.reduce((sum, segment) => sum + segment.text.length, 0)).toBeLessThanOrEqual(200000)
    expect(rows.at(-1)?.text).toHaveLength(10000)
  })

  it('runs three utterances and their target languages concurrently with at most twelve in-flight requests', async () => {
    const answer = deferred<string>(); let active = 0, peak = 0
    const keys: string[] = []
    const f = fixture({ translate: async () => {
      active++; peak = Math.max(peak, active); keys.push(access().key)
      try { return await answer.promise } finally { active-- }
    } })
    for (const language of ['de', 'en', 'ko', 'zh'] as const) await f.approve(f.join(profile(language, language)))
    await f.rooms.command(f.host, { type: 'start' })
    for (let i = 0; i < 25; i++) f.emit(0, `turn-${i}`, String(i))
    await vi.waitFor(() => expect(active).toBe(12))
    expect(keys).toHaveLength(12)
    expect(f.rooms.state(f.host).segments.filter(segment => segment.failed)).toHaveLength(5)
    answer.resolve('translated'); await f.settle()
    expect(peak).toBe(12); expect(active).toBe(0)
    expect(keys).toHaveLength(80)
    expect(new Set(keys)).toEqual(new Set([f.owner.key]))
  })

  it('keeps the paying host context isolated across concurrently translating rooms and awaits', async () => {
    const answer = deferred<string>(), scopes: { text: string; before: string; after?: string }[] = []
    const f = fixture({ translate: async text => {
      const scope = { text, before: access().key, after: undefined as string | undefined }; scopes.push(scope)
      const result = await answer.promise; scope.after = access().key; return result
    } })
    const otherOwner: Access = { ...f.owner, key: 'sk-second-room-host', abort: new AbortController(), sockets: new Set() }
    const otherHost = f.rooms.create(otherOwner, profile('Other host', 'ja'))
    f.rooms.connect(otherHost, () => {}, vi.fn())
    const otherGuest = f.rooms.join(f.rooms.state(otherHost).invite!, profile('Other guest', 'de'))
    await f.approve(f.join(profile('B', 'de')))
    await f.rooms.command(otherHost, { type: 'approve', participantId: otherGuest.id })
    await f.rooms.command(f.host, { type: 'start' }); await f.rooms.command(otherHost, { type: 'start' })
    f.emit(0, 'first room'); f.emit(1, 'second room')
    await vi.waitFor(() => expect(scopes).toHaveLength(2))
    answer.resolve('translated'); await Promise.all([f.settle(), otherHost.room.queue])
    expect(scopes).toEqual([
      { text: 'first room', before: f.owner.key, after: f.owner.key },
      { text: 'second room', before: otherOwner.key, after: otherOwner.key },
    ])
  })
})
