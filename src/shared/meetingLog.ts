/**
 * S35: 会議データ永続化 v2 の純ロジック —— 追記専用イベントログの読み書き。
 *
 * 会議フォルダ内 `segments.jsonl` が唯一の真実。1行=1イベント。
 * 同一segment idの修正(R17マージ/S19調停/S4-6送達補正)は**追記**され、
 * 読み込みは「同一idは最後が勝つ」で畳む=メモリ上のid上書きセマンティクスと1対1。
 *
 * 読み手の義務(S35-6): 未知フィールドは無視・未知kindはスキップ・壊れた行は捨てて
 * 続行(電源断で末尾行が書きかけになるのは正常系)。書き手の義務(S35-2): seqは
 * 会議内で明示的に単調増加(行順に頼らない。truncate後の追記事故を検知するため)。
 */
import type { MeetingFinalizationOutcome, TranscriptSegment } from './types'
import type { EpochPair } from './languageProfile'

export const MEETING_LOG_VERSION = 1

export type SegmentEvent =
  | { v: number; seq: number; at: number; kind: 'upsert'; segment: TranscriptSegment }
  | { v: number; seq: number; at: number; kind: 'remove'; id: string }
  | { v: number; seq: number; at: number; kind: 'meta'; meta: Record<string, unknown> }

/** 会議フォルダ直下 meeting.json(壁時計はここのt0WallMsだけに閉じる=S35-3) */
export interface MeetingMeta {
  formatVersion: number
  /** 将来の同期・共有キー(stamp=IDの弱点解消) */
  meetingId: string
  stamp: string
  t0WallMs: number
  myLang: string
  meetingLang: string
  /** S11-8: meeting publishと同じ原子writeで保存する初回runtime selection。 */
  initialCapabilitySelectionV2?: {
    readonly eventVersion: 2
    readonly initialSelection: EpochPair
  }
}

export function encodeEventLine(ev: SegmentEvent | AudioEvent): string {
  return `${JSON.stringify(ev)}\n`
}

export interface ParsedEvents {
  events: SegmentEvent[]
  /** 捨てた行数(壊れた行+未知kind)。0以外は読めた範囲で続行した印 */
  dropped: number
  /** seqが逆行していたか(truncate後の追記など、ログの整合が疑わしい印) */
  seqRegression: boolean
}

/** 1行をイベントへ。形式不明はnull(捨てる判断は呼び出し側で数える) */
function parseLine(line: string): SegmentEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.v !== 'number' || typeof o.seq !== 'number' || typeof o.at !== 'number') return null
  const base = { v: o.v, seq: o.seq, at: o.at }
  // 未知フィールドはここで自然に落ちる(必要なものだけ取り出す)
  if (o.kind === 'upsert' && typeof o.segment === 'object' && o.segment !== null) {
    return { ...base, kind: 'upsert', segment: o.segment as TranscriptSegment }
  }
  if (o.kind === 'remove' && typeof o.id === 'string') {
    return { ...base, kind: 'remove', id: o.id }
  }
  if (o.kind === 'meta' && typeof o.meta === 'object' && o.meta !== null) {
    return { ...base, kind: 'meta', meta: o.meta as Record<string, unknown> }
  }
  return null // 未知kind(将来形式)はスキップ=前方互換
}

export function parseEventLines(text: string): ParsedEvents {
  const events: SegmentEvent[] = []
  let dropped = 0
  let seqRegression = false
  let lastSeq = -Infinity
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const ev = parseLine(line)
    if (!ev) {
      dropped += 1
      continue
    }
    if (ev.seq <= lastSeq) seqRegression = true
    lastSeq = ev.seq
    events.push(ev)
  }
  return { events, dropped, seqRegression }
}

export interface FoldedMeeting {
  /** 初出順(表示は別途startMsで整列してよい)。同一idは最後のupsertが勝つ */
  segments: TranscriptSegment[]
  /** metaイベントの浅いマージ(保護アノテーションaudioProtected等) */
  meta: Record<string, unknown>
}

// ---- S35-4: audio.jsonl(音声チャンクのメタイベント) ----

export type AudioChannel = 'remote' | 'mic' | 'ai'

export type AudioEvent =
  | {
      v: number
      seq: number
      at: number
      kind: 'chunk-open'
      chunk: { path: string; channel: AudioChannel; startMs: number; sampleRate: number }
    }
  | { v: number; seq: number; at: number; kind: 'chunk-close'; path: string; durationMs: number }
  | { v: number; seq: number; at: number; kind: 'purged'; path: string }

/** 畳み込み後のチャンク像。closed=false はクラッシュ中断の印(S35-4) */
export interface AudioChunk {
  path: string
  channel: AudioChannel
  /** 会議相対ms(S35-3)。発言のstartMs/endMsからこのチャンク内オフセットを計算する */
  startMs: number
  sampleRate: number
  durationMs: number | null
  closed: boolean
  purged: boolean
}

function parseAudioLine(line: string): AudioEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.v !== 'number' || typeof o.seq !== 'number' || typeof o.at !== 'number') return null
  const base = { v: o.v, seq: o.seq, at: o.at }
  if (o.kind === 'chunk-open' && typeof o.chunk === 'object' && o.chunk !== null) {
    const c = o.chunk as Record<string, unknown>
    if (
      typeof c.path === 'string' &&
      (c.channel === 'remote' || c.channel === 'mic' || c.channel === 'ai') &&
      typeof c.startMs === 'number' &&
      typeof c.sampleRate === 'number'
    ) {
      return {
        ...base,
        kind: 'chunk-open',
        chunk: { path: c.path, channel: c.channel, startMs: c.startMs, sampleRate: c.sampleRate }
      }
    }
    return null
  }
  if (o.kind === 'chunk-close' && typeof o.path === 'string' && typeof o.durationMs === 'number') {
    return { ...base, kind: 'chunk-close', path: o.path, durationMs: o.durationMs }
  }
  if (o.kind === 'purged' && typeof o.path === 'string') {
    return { ...base, kind: 'purged', path: o.path }
  }
  return null // 未知kindはスキップ=前方互換(S35-6)
}

export function parseAudioEventLines(text: string): {
  events: AudioEvent[]
  dropped: number
} {
  const events: AudioEvent[] = []
  let dropped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const ev = parseAudioLine(line)
    if (ev) events.push(ev)
    else dropped += 1
  }
  return { events, dropped }
}

export function foldAudioChunks(events: AudioEvent[]): AudioChunk[] {
  const byPath = new Map<string, AudioChunk>()
  for (const ev of events) {
    if (ev.kind === 'chunk-open') {
      byPath.set(ev.chunk.path, {
        ...ev.chunk,
        durationMs: null,
        closed: false,
        purged: false
      })
    } else if (ev.kind === 'chunk-close') {
      const chunk = byPath.get(ev.path)
      if (chunk) {
        chunk.durationMs = ev.durationMs
        chunk.closed = true
      }
    } else if (ev.kind === 'purged') {
      const chunk = byPath.get(ev.path)
      if (chunk) chunk.purged = true
    }
  }
  return [...byPath.values()]
}

/** S35 Phase3: 閲覧のヘルス(履歴UIが破損を隠さず表示するための観測値) */
export interface MeetingHealth {
  /** 捨てた行数(電源断truncate等)。0以外=読めた範囲で表示している印 */
  dropped: number
  /** seq逆行(truncate後の追記等)。ログの整合が疑わしい印 */
  seqRegression: boolean
  /** meeting.jsonが無い/壊れている(segments.jsonlから復元して閲覧継続=フォールバック) */
  metaBroken: boolean
  /** Missing only for legacy/crash-truncated meetings. */
  finalization: MeetingFinalizationOutcome | null
}

/** meeting.jsonの寛容な解釈。形式不明はnull(呼び出し側がフォールバックする) */
export function parseMeetingMeta(text: string | null): MeetingMeta | null {
  if (!text) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  if (
    typeof m.formatVersion !== 'number' ||
    typeof m.stamp !== 'string' ||
    typeof m.t0WallMs !== 'number'
  ) {
    return null
  }
  return {
    formatVersion: m.formatVersion,
    meetingId: typeof m.meetingId === 'string' ? m.meetingId : '',
    stamp: m.stamp,
    t0WallMs: m.t0WallMs,
    myLang: typeof m.myLang === 'string' ? m.myLang : 'ja',
    meetingLang: typeof m.meetingLang === 'string' ? m.meetingLang : 'auto',
    ...('initialCapabilitySelectionV2' in m
      ? { initialCapabilitySelectionV2: m.initialCapabilitySelectionV2 as MeetingMeta['initialCapabilitySelectionV2'] }
      : {})
  }
}

/**
 * S35 Phase3: 会議フォルダの閲覧データを畳む(履歴UIの読み口)。
 * meeting.json破損はmetaBroken=trueで報告しつつ、segments.jsonlだけで閲覧を継続する
 * (「segments.jsonlは健在なのに会議が開けない」非対称破損を読み側でも作らない)
 */
export function foldMeetingSession(
  segmentsText: string,
  meetingJsonText: string | null
): {
  segments: TranscriptSegment[]
  meta: Record<string, unknown>
  meetingMeta: MeetingMeta | null
  health: MeetingHealth
} {
  const parsed = parseEventLines(segmentsText)
  const folded = foldSegments(parsed.events)
  const meetingMeta = parseMeetingMeta(meetingJsonText)
  const rawFinalization = folded.meta.meetingFinalization
  const finalization = parseMeetingFinalization(rawFinalization)
  return {
    segments: folded.segments,
    meta: folded.meta,
    meetingMeta,
    health: {
      dropped: parsed.dropped,
      seqRegression: parsed.seqRegression,
      metaBroken: meetingMeta === null,
      finalization
    }
  }
}

function parseMeetingFinalization(value: unknown): MeetingFinalizationOutcome | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.kind === 'complete' && Array.isArray(record.issues) && record.issues.length === 0) {
    return { kind: 'complete', issues: [] }
  }
  if ((record.kind !== 'incomplete' && record.kind !== 'failed') || !Array.isArray(record.issues)) return null
  const issues = record.issues.flatMap((candidate) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return []
    const issue = candidate as Record<string, unknown>
    const stages = new Set([
      'remote-flush', 'my-flush', 'remote-close', 'my-close', 'translation',
      'abort', 'quiesce', 'drain', 'recording', 'artifact', 'release'
    ])
    if (!stages.has(String(issue.stage)) || (issue.kind !== 'timeout' && issue.kind !== 'error') || typeof issue.reason !== 'string') return []
    return [{
      stage: issue.stage as import('./types').MeetingFinalizationIssue['stage'],
      kind: issue.kind as import('./types').MeetingFinalizationIssue['kind'],
      reason: issue.reason
    }]
  })
  if (issues.length !== record.issues.length || issues.length === 0) return null
  return { kind: record.kind, issues }
}

export function foldSegments(events: SegmentEvent[]): FoldedMeeting {
  const byId = new Map<string, TranscriptSegment>()
  const meta: Record<string, unknown> = {}
  for (const ev of events) {
    if (ev.kind === 'upsert') {
      byId.set(ev.segment.id, ev.segment) // Mapは初出位置を保つ=上書きでも表示順が動かない
    } else if (ev.kind === 'remove') {
      byId.delete(ev.id)
    } else if (ev.kind === 'meta') {
      Object.assign(meta, ev.meta)
    }
  }
  return { segments: [...byId.values()], meta }
}
