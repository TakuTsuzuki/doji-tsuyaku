import type { UiLanguage } from './types'
import { uiText } from './uiLanguage'
import { minutesForReader } from './minutesV2/render'

/**
 * S73: 会議ノート → カレンダー予定の**方針**(純関数)。
 *
 * 前提(CORE-0b):
 * - 書き込み先はアプリ所有カレンダー(CALENDAR_TITLE)だけ。既存の予定は変更しない
 *   (招待された予定の変更は主催者・他参加者へ同期し得る=秘密漏洩の上限が書けない)。
 *   既存予定の題名は借らず、履歴の表示名だけを使う。
 * - 停止時の自動書き込みは**暫定版**(題名に暫定の印)。owner はノートを消してしまうことがあるので、
 *   確定を待たずに放り込んでおく価値がある。確定で同じ予定を確定版に更新する。
 * - Calendar.app の検索は予定の題名・メモ本文に一致する。議事録本文をメモへ入れるのは
 *   「あの会話はいつだったか」を検索で当てるため。上限は同期先(iCloud/Google)への
 *   負荷と表示の都合で有界にする。
 * - helper(calendar-apple)は事実の読み書きだけを持ち、題名・本文の決め方はここに閉じる。
 */

/** アプリ所有カレンダーの題名。利用者の他カレンダーと衝突しない固有名 */
export const CALENDAR_TITLE = '同時通訳'

/** メモ本文の上限(書記素単位ではなく UTF-16 長。同期先の制限より十分小さい) */
export const CALENDAR_NOTES_MAX_CHARS = 8_000

/** 会議が短くても予定として見える最小の長さ */
export const CALENDAR_MIN_DURATION_MS = 60_000

/** 既存予定を「同じ会議」とみなす重なり(短い方の長さに対する比) */
export const CALENDAR_MATCH_MIN_OVERLAP = 0.5

/** これ以上続く時間指定の予定は会議ではなく「その日の枠」(S74-9) */
export const CALENDAR_DAY_BLOCK_MS = 12 * 60 * 60_000

export interface OverlappingCalendarEvent {
  title: string
  startMs: number
  endMs: number
  calendar: string
  allDay?: boolean
}

export interface CalendarEntry {
  title: string
  startMs: number
  endMs: number
  notes: string
  /** 該当ノートをアプリで開く custom protocol URL */
  url: string | null
}

export interface CalendarEntryInput {
  meetingId: string
  openerPort: number
  /** 履歴の表示名(手動リネーム or 自動命名 or 日時タイトル) */
  historyTitle: string
  confirmed: boolean
  startMs: number
  endMs: number
  /** 保存済み議事録 Markdown(自動保存と同じ本文) */
  minutes: string
  /** `sessions/<stamp>/minutes.md` の絶対パス(null ならファイルリンクなし) */
  minutesPath: string | null
  language: UiLanguage
}

/** 終了が開始以前・極端に短い会議でも予定として成立する時間帯へ整える */
export function calendarWindow(startMs: number, endMs: number): { startMs: number; endMs: number } {
  const start = Math.round(startMs)
  const end = Math.max(Math.round(endMs), start + CALENDAR_MIN_DURATION_MS)
  return { startMs: start, endMs: end }
}

/**
 * S74-9: 終日予定と、12 時間以上続く時間指定の予定は「その日の枠」であって会議ではない。
 * Google の「不在」予定は終日にできず 0:00〜24:00 の時間指定で届く(owner 2026-09-28 実地: 同僚の
 * 「代休（9/23）」が会議の予定になり、題名・議事録の文脈・保存ファイル名に入った)。
 */
export function isDayBlockEvent(event: { allDay?: boolean; startMs: number; endMs: number }): boolean {
  return event.allDay === true || event.endMs - event.startMs >= CALENDAR_DAY_BLOCK_MS
}

/**
 * 会議の時間帯と最も一致する既存予定。その日の枠(isDayBlockEvent)は会議ではないので除外する。
 * 重なりが短い方の長さの半分に満たないものは同じ会議とみなさない。並べるのは重なり÷和集合(S78-3。
 * 重なりの長さで比べると、会議を含む長い枠が実際の会議に勝つ)。
 */
export function pickMatchingEvent(
  meeting: { startMs: number; endMs: number },
  events: readonly OverlappingCalendarEvent[],
  minOverlap = CALENDAR_MATCH_MIN_OVERLAP
): OverlappingCalendarEvent | null {
  let best: { event: OverlappingCalendarEvent; overlap: number } | null = null
  for (const event of events) {
    if (isDayBlockEvent(event)) continue
    if (!event.title.trim()) continue
    const overlap = Math.min(meeting.endMs, event.endMs) - Math.max(meeting.startMs, event.startMs)
    if (overlap <= 0) continue
    const shorter = Math.min(meeting.endMs - meeting.startMs, event.endMs - event.startMs)
    if (shorter <= 0 || overlap / shorter < minOverlap) continue
    const match = overlap / (Math.max(meeting.endMs, event.endMs) - Math.min(meeting.startMs, event.startMs))
    if (!best || match > best.overlap) best = { event, overlap: match }
  }
  return best?.event ?? null
}

/**
 * 予定の題名。先頭の印でアプリが書いた予定と分かる。
 * 停止時の暫定版は末尾に暫定の印を付け、確定で同じ予定の題名から消える。
 */
export function companionTitle(
  historyTitle: string,
  confirmed: boolean,
  language: UiLanguage
): string {
  const mark = confirmed ? '' : ` ${uiText(language, '(未確定)', '(draft)')}`
  return `📝 ${historyTitle.trim()}${mark}`
}

/** 本文の切り詰め(UTF-16 サロゲートを割らない) */
export function truncateNotes(text: string, maxChars = CALENDAR_NOTES_MAX_CHARS): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  let cut = maxChars
  const code = text.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  return { text: text.slice(0, cut).trimEnd(), truncated: true }
}

export function composeCalendarNotes(
  minutes: string,
  minutesPath: string | null,
  language: UiLanguage,
  maxChars = CALENDAR_NOTES_MAX_CHARS,
  opener?: { meetingId: string; port: number }
): string {
  const header = uiText(language, '同時通訳の議事録', 'Minutes by 同時通訳')
  const file = fileUrl(minutesPath)
  const links = opener
    ? [
        `${uiText(language, '同時通訳で開く', 'Open in 同時通訳')}: jido://note/${opener.meetingId}`,
        `${uiText(language, 'ブラウザーで開く', 'Open in browser')}: http://127.0.0.1:${opener.port}/note/${opener.meetingId}`,
        ...(file ? [`${uiText(language, 'ファイル', 'File')}: ${file}`] : [])
      ].join('\n')
    : ''
  const footerLines: string[] = []
  if (!opener && minutesPath) footerLines.push(`${uiText(language, 'ファイル', 'File')}: ${minutesPath}`)
  const footer = footerLines.length > 0 ? `\n\n---\n${footerLines.join('\n')}` : ''
  const prefix = links ? `${links}\n\n` : ''
  const budget = Math.max(0, maxChars - prefix.length - header.length - footer.length - 8)
  // S5-3b: カレンダーのメモはプレーンテキスト。根拠コメントが記号の列として見える
  // AP-154: 読み戻した minutes.md(以前のビルドが書いたもの)に残る `S?`・`担当: null` もメモへ出さない
  const body = truncateNotes(minutesForReader(minutes, language).trim(), budget)
  const omitted = body.truncated ? `\n…\n(${uiText(language, '以降は省略。全文はファイルを参照', 'Truncated. See the file for the full text')})` : ''
  return `${prefix}${header}\n\n${body.text}${omitted}${footer}`
}

export function fileUrl(path: string | null): string | null {
  if (!path) return null
  if (!path.startsWith('/')) return null
  return `file://${encodeURI(path)}`
}

/** ノート 1 件 → 予定 1 件。helper へ渡す形へ畳む */
export function buildCalendarEntry(input: CalendarEntryInput): CalendarEntry {
  const window = calendarWindow(input.startMs, input.endMs)
  return {
    title: companionTitle(input.historyTitle, input.confirmed, input.language),
    startMs: window.startMs,
    endMs: window.endMs,
    notes: composeCalendarNotes(input.minutes, input.minutesPath, input.language, CALENDAR_NOTES_MAX_CHARS, {
      meetingId: input.meetingId,
      port: input.openerPort
    }),
    url: `jido://note/${input.meetingId}`
  }
}
