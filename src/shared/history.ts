import { LANG_LABEL } from './types'
import { uiText } from './uiLanguage'
import type { Lang, ListenLang, MeetingFinalizationOutcome, TranscriptSegment, UiLanguage } from './types'
import type { MeetingHealth } from './meetingLog'
import type { CalendarAttendee } from './counterparts'
import type { OverlappingCalendarEvent } from './calendarEntry'
import type { LinkedEvent } from './minutesRecord'

/**
 * S26: 会議履歴の純ロジック(DESIGN-UI-COCKPIT-V2 §4)。
 * 正本は userData 配下のファイル(transcripts/*.md 等)。ここでは
 * stamp解釈・md逆パース・一覧グルーピングだけを担い、fsには触れない。
 */

/** 履歴一覧の1エントリ(mainがuserData走査で組み立てる) */
export interface HistoryEntry {
  stamp: string
  title: string
  startedAtMs: number
  hasMinutes: boolean
  hasRecording: boolean
  /** 所属フォルダ(未分類はnull)。S26-6 */
  folderId: string | null
  /** S35-9①: 会議フォルダの音声容量(新形式のみ。表示はformatAudioBytes) */
  audioBytes?: number
  /** S35-9③: 自動削除からの保護アノテーション(新形式のみ) */
  audioProtected?: boolean
}

/** S26-6: ユーザー作成フォルダ(メモ.app型のサイドバー整理) */
export interface HistoryFolder {
  id: string
  name: string
}

/** HISTORY_LIST の戻り値 */
export interface HistoryListData {
  folders: HistoryFolder[]
  entries: HistoryEntry[]
}

export type HistoryBatchAction =
  | { kind: 'move-folder'; folderId: string | null }
  | { kind: 'delete-recordings' }
  | { kind: 'set-audio-protected'; protected: boolean }
  | { kind: 'trash-meetings' }

/** Renderer sends identifiers only. Main resolves every path from current history. */
export interface HistoryBatchCommand {
  /** A user intent identity. Same id retries; a new id is a new operation. */
  operationId: string
  stamps: string[]
  action: HistoryBatchAction
}

export type HistoryContextTarget =
  | { kind: 'session'; stamp: string }
  | { kind: 'sessions'; stamps: string[] }
  | { kind: 'folder'; id: string }

export type HistoryBatchItemResult =
  | { stamp: string; status: 'succeeded' }
  | { stamp: string; status: 'failed'; code: 'io-failed' | 'unsupported-legacy-format' }

export type HistoryBatchResult =
  | { kind: 'rejected'; code: 'invalid-request' | 'not-current-history' | 'active-meeting' | 'folder-not-found'; results: [] }
  | { kind: 'success' | 'partial' | 'failed'; results: HistoryBatchItemResult[] }

/**
 * S26-6: ユーザー編集メタデータ(userData/history-meta.json)。
 * 会議の内容(md)は正本のまま、ユーザーが与えた表示名とフォルダ分類だけをここに持つ。
 */
export interface HistoryMeta {
  folders: HistoryFolder[]
  /**
   * S31-4: `autoTitle`=この表示名は自動命名で付けたもの。手動リネームと区別できないと、
   * 命名ロジックを直しても「ユーザーが付けた名前かもしれない」ため作り直せない
   */
  sessions: Record<string, {
    title?: string
    folderId?: string
    autoTitle?: boolean
    calendarEvent?: { eventId: string; calendarId: string | null }
    candidateEventId?: string
    /** S74-3: 利用者が確定シートで選んだ既存予定。 */
    linkedEvent?: LinkedEvent
    /** S78-3: 利用者が確定シートで「紐付けない」を選んだ(開始時の推定も使わない) */
    linkedNone?: true
    confirmedAt?: string
  }>
  /**
   * S31-4: 既存会議への自動命名を一括実行した時刻(ISO)。**一度きりの移行処理**の
   * 完了印で、以後の会議は生成のたびに命名されるためこの一括処理は走らせない
   */
  autoTitledAt?: string
}

export interface HistoryCandidateEvent {
  eventId?: string
  title: string
  calendar: string
  attendees: CalendarAttendee[]
}

export interface CalendarCandidateEvent extends OverlappingCalendarEvent {
  eventId?: string
  /** S78: EventKit calendarIdentifier(予定が載っているカレンダー) */
  calendarId?: string
  /** S78: 予定の URL(`jido://note/` はアプリが書いた予定) */
  url?: string
  /** S78: 主催者が取り消した予定 */
  canceled?: boolean
  /** S78: 予定の空き時間の扱い。free(予定なし扱い=勤務場所・参考の枠)は会議ではない */
  availability?: 'free' | 'busy' | 'tentative' | 'unavailable' | 'notSupported'
  attendees?: CalendarAttendee[]
  /** 予定のメモ欄(議題)。読むだけで書き換えない */
  notes?: string
}

export const EMPTY_HISTORY_META: HistoryMeta = { folders: [], sessions: {} }

/** フォルダ作成(名前は空不可。呼び出し側でtrim済みを渡す) */
export function metaCreateFolder(meta: HistoryMeta, id: string, name: string): HistoryMeta {
  if (!name.trim()) return meta
  return { ...meta, folders: [...meta.folders, { id, name: name.trim() }] }
}

export function metaRenameFolder(meta: HistoryMeta, id: string, name: string): HistoryMeta {
  if (!name.trim()) return meta
  return {
    ...meta,
    folders: meta.folders.map((f) => (f.id === id ? { ...f, name: name.trim() } : f))
  }
}

/** フォルダ削除: 中の会議は削除せず未分類(すべての会議)へ戻す */
export function metaDeleteFolder(meta: HistoryMeta, id: string): HistoryMeta {
  const sessions = Object.fromEntries(
    Object.entries(meta.sessions).map(([stamp, s]) =>
      s.folderId === id ? [stamp, { ...s, folderId: undefined }] : [stamp, s]
    )
  )
  return { folders: meta.folders.filter((f) => f.id !== id), sessions }
}

/** 会議のフォルダ移動(folderId=nullで未分類へ) */
export function metaAssignSession(
  meta: HistoryMeta,
  stamp: string,
  folderId: string | null
): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return {
    ...meta,
    sessions: { ...meta.sessions, [stamp]: { ...prev, folderId: folderId ?? undefined } }
  }
}

/** 会議の表示名変更(空はメタ削除=日時タイトルへ戻す) */
export function metaRenameSession(meta: HistoryMeta, stamp: string, title: string): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return {
    ...meta,
    sessions: { ...meta.sessions, [stamp]: { ...prev, title: title.trim() || undefined } }
  }
}

/** S73: カレンダー予定 ID の保存(表示名・フォルダは触らない) */
export function metaSetCalendarEvent(meta: HistoryMeta, stamp: string, calendarEvent: { eventId: string; calendarId: string | null }): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return { ...meta, sessions: { ...meta.sessions, [stamp]: { ...prev, calendarEvent } } }
}

/** S74-0: 候補だけを保存し、表示名・フォルダ・書込み先予定は触らない。 */
export function metaSetCandidateEventId(
  meta: HistoryMeta,
  stamp: string,
  candidateEventId: string
): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return { ...meta, sessions: { ...meta.sessions, [stamp]: { ...prev, candidateEventId } } }
}

/**
 * S74-3: 表示名・フォルダ・カレンダー予定 ID を触らず紐付け先だけを保存する。
 * S78-3: 'none' は利用者が「紐付けない」を選んだ事実(null=まだ選んでいない・新しい予定)と区別して残す。
 */
export function metaSetLinkedEvent(meta: HistoryMeta, stamp: string, linkedEvent: LinkedEvent | 'none' | null): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return {
    ...meta,
    sessions: {
      ...meta.sessions,
      [stamp]: {
        ...prev,
        linkedEvent: linkedEvent === 'none' ? undefined : linkedEvent ?? undefined,
        linkedNone: linkedEvent === 'none' ? true : undefined
      }
    }
  }
}

export function metaSetConfirmedAt(meta: HistoryMeta, stamp: string, confirmedAt: string): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  return { ...meta, sessions: { ...meta.sessions, [stamp]: { ...prev, confirmedAt } } }
}

export function metaClearConfirmedAt(meta: HistoryMeta, stamp: string): HistoryMeta {
  const prev = meta.sessions[stamp] ?? {}
  const { confirmedAt: _confirmedAt, ...next } = prev
  return { ...meta, sessions: { ...meta.sessions, [stamp]: next } }
}

/** 会議削除時のメタ掃除 */
export function metaRemoveSession(meta: HistoryMeta, stamp: string): HistoryMeta {
  const sessions = { ...meta.sessions }
  delete sessions[stamp]
  return { ...meta, sessions }
}

/** 閲覧モードへ渡す1セッション分のデータ */
export interface HistorySessionData {
  stamp: string
  title: string
  segments: TranscriptSegment[]
  /** minutes/<stamp>.md の生Markdown(無ければnull) */
  minutesMd: string | null
  /**
   * S35 Phase3: 閲覧元の形式。v2=会議フォルダ(segments.jsonl畳み込み。言語・id・endMs保持)/
   * md=旧transcripts/*.mdの逆パース(S26-3。閲覧専用の過去資産)
   */
  source?: 'v2' | 'md'
  /** S35 Phase3: v2閲覧のヘルス(破損を隠さず表示する)。mdはundefined */
  health?: MeetingHealth
  /** Canonical terminal result folded from the append-only meeting log. */
  finalization?: MeetingFinalizationOutcome
}

/**
 * S35 Phase3: 両形式の一覧マージ。同一stampは新形式(v2)が勝つ
 * (新形式の会議はtranscripts/*.mdにも派生描画が残るため、二重表示させない)
 */
export function mergeHistoryEntries(v2: HistoryEntry[], md: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set(v2.map((e) => e.stamp))
  return [...v2, ...md.filter((e) => !seen.has(e.stamp))].sort(
    (a, b) => b.startedAtMs - a.startedAtMs
  )
}

/** S12のstamp(meeting-YYYYMMDD-HHmmss)をローカル時刻へ復元。不正はnull */
export function stampToDate(stamp: string): Date | null {
  const m = /^meeting-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  const date = new Date(y, mo - 1, d, h, mi, s)
  // Dateの繰り上がり(13月→翌年1月など)は不正な入力として弾く
  if (date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  return date
}

/** タイトルのカスケード: ブリーフ議題 > 日時表記(§4.2) */
export function historyTitle(agenda: string, startedAt: Date, language: UiLanguage = 'ja'): string {
  const trimmed = agenda.trim()
  if (trimmed) return trimmed
  return uiText(language, '{0} の会議', 'Meeting {0}', { 0: historyTimeLabel(startedAt.getTime(), language) })
}

/** The meeting timestamp is metadata, formatted in the display language. */
export function historyTimeLabel(startedAtMs: number, language: UiLanguage = 'ja'): string {
  return new Intl.DateTimeFormat(language, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(startedAtMs))
}

export type HistoryGroupLabel = '今日' | '昨日' | '過去7日' | 'それ以前'

export function historyGroupText(label: HistoryGroupLabel, language: UiLanguage): string {
  const labels = {
    今日: uiText(language, '今日', 'Today'),
    昨日: uiText(language, '昨日', 'Yesterday'),
    過去7日: uiText(language, '過去7日', 'Previous 7 days'),
    それ以前: uiText(language, 'それ以前', 'Earlier')
  }
  return labels[label]
}

/** サイドバーのグルーピング(Kanary準拠)。各グループ内は新しい順 */
export function groupHistory(
  entries: HistoryEntry[],
  nowMs: number
): Array<{ label: HistoryGroupLabel; entries: HistoryEntry[] }> {
  const now = new Date(nowMs)
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayMs = 24 * 60 * 60 * 1000
  const buckets: Record<HistoryGroupLabel, HistoryEntry[]> = {
    今日: [],
    昨日: [],
    過去7日: [],
    それ以前: []
  }
  for (const e of entries) {
    if (e.startedAtMs >= startOfToday) buckets['今日'].push(e)
    else if (e.startedAtMs >= startOfToday - dayMs) buckets['昨日'].push(e)
    else if (e.startedAtMs >= startOfToday - 7 * dayMs) buckets['過去7日'].push(e)
    else buckets['それ以前'].push(e)
  }
  return (Object.keys(buckets) as HistoryGroupLabel[])
    .map((label) => ({
      label,
      entries: buckets[label].sort((a, b) => b.startedAtMs - a.startedAtMs)
    }))
    .filter((g) => g.entries.length > 0)
}

/**
 * 閲覧表示用の言語ヒューリスティック(表示スタイルの選択にのみ使用)。
 * 保存mdは原文言語を記録していないため復元できない。かな→ja、CJK漢字のみ→zh、
 * それ以外→en。対応3言語(R23)の表示分類としては十分で、通訳経路には使わない
 */
export function guessLang(text: string): ListenLang {
  if (/[぀-ヿ]/.test(text)) return 'ja'
  if (/[一-鿿]/.test(text)) return 'zh'
  return 'en'
}

const LABEL_TO_LANG: Record<string, Lang> = Object.fromEntries(
  (Object.entries(LANG_LABEL) as Array<[ListenLang, string]>)
    .filter(([lang]) => lang !== 'auto')
    .map(([lang, label]) => [label, lang as Lang])
)

/**
 * S26-3: renderTranscriptMarkdown(S12)の逆パース。
 * 旧セッション(mdのみ)をアプリ内で閲覧するためのベストエフォート復元。
 * 未知の行・未知の訳ラベルは無視し、パース不能でも例外を出さない(前方互換)
 */
export function parseTranscriptMarkdown(md: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  let current: TranscriptSegment | null = null
  for (const line of md.split('\n')) {
    const head = /^- \*\*\[(\d{2,}):(\d{2})\] (.+?)\*\*: (.*)$/.exec(line)
    if (head) {
      const [, mm, ss, speaker, text] = head
      current = {
        id: `hist-${segments.length}`,
        speaker,
        lang: guessLang(text),
        text,
        translations: {},
        isFinal: true,
        startMs: (Number(mm) * 60 + Number(ss)) * 1000
      }
      segments.push(current)
      continue
    }
    const tr = /^ {2}- (.+?): (.*)$/.exec(line)
    if (tr && current) {
      const lang = LABEL_TO_LANG[tr[1]]
      if (lang) current.translations = { ...current.translations, [lang]: tr[2] }
    }
  }
  return segments
}
