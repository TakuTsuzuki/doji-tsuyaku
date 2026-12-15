import { isSentenceEnd } from './sentenceEnd'
import type { TranslationFailureReason } from './translationRetry'
import {
  DEFAULT_TRANSCRIPT_DISPLAY,
  type Lang,
  type ListenLang,
  type TranscriptDisplayFormat,
  type TranscriptDisplayPreferences,
  type TranscriptGrouping,
  type TranscriptSegment,
  type TranscriptSpeakerFilter
} from './types'

export interface ViewLine {
  lang: Lang | 'unknown'
  text: string | null
  isOriginal: boolean
  provisional?: boolean
  /** S66-2: present only when the translation job for this language ended in `failed`. */
  failure?: { reason: TranslationFailureReason; retryable: boolean }
}

export interface ViewLangs {
  meetingLang: ListenLang
  myLang: Lang
}

export function isNearBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  threshold = 40
): boolean {
  if (scrollHeight <= clientHeight) return true
  return scrollHeight - scrollTop - clientHeight <= threshold
}

const knownLang = (language: TranscriptSegment['lang']): Lang | undefined =>
  language === 'auto' ? undefined : language

const originalLine = (segment: TranscriptSegment): ViewLine => ({
  lang: knownLang(segment.lang) ?? 'unknown',
  text: segment.text,
  isOriginal: true
})

const slot = (segment: TranscriptSegment, language: Lang): ViewLine | null => {
  if (segment.lang === language) return { lang: language, text: segment.text, isOriginal: true }
  const translated = segment.translations?.[language]
  const state = segment.translationStates?.[language]
  if (translated !== undefined) {
    return state !== undefined && state !== 'done'
      ? { lang: language, text: translated, isOriginal: false, provisional: true }
      : { lang: language, text: translated, isOriginal: false }
  }
  if (state === 'queued' || state === 'running') return { lang: language, text: null, isOriginal: false }
  if (state === 'failed') {
    const outcome = segment.translationOutcomes?.[language]
    const failure = outcome?.kind === 'failed'
      ? { reason: outcome.reason, retryable: outcome.retryable }
      : { reason: 'adapter-failed' as const, retryable: true }
    return { lang: language, text: null, isOriginal: false, failure }
  }
  return null
}

const resolveMeetingLang = (
  segment: TranscriptSegment,
  meetingLang: ListenLang
): Lang | undefined => {
  if (meetingLang !== 'auto') return meetingLang
  // CORE-5(監査 2026-09-29 D-3): 相手の言語が分からない自分の発話に、訳先を英語などへ決め打ちしない
  if (segment.speaker === 'me') return undefined
  return knownLang(segment.lang)
}

export function normalizeTranscriptDisplay(value: unknown): TranscriptDisplayPreferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...DEFAULT_TRANSCRIPT_DISPLAY }
  }
  const record = value as Record<string, unknown>
  const format = record.format === 'translated_with_original' || record.format === 'original'
    ? record.format
    : DEFAULT_TRANSCRIPT_DISPLAY.format
  const speakers = record.speakers === 'both' || record.speakers === 'remote' || record.speakers === 'me'
    ? record.speakers
    : DEFAULT_TRANSCRIPT_DISPLAY.speakers
  const grouping: TranscriptGrouping = record.grouping === 'turn' || record.grouping === 'utterance'
    ? record.grouping
    : DEFAULT_TRANSCRIPT_DISPLAY.grouping
  return { format, speakers, grouping }
}

export function filterTranscriptSegments(
  segments: readonly TranscriptSegment[],
  speakers: TranscriptSpeakerFilter
): TranscriptSegment[] {
  if (speakers === 'both') return [...segments]
  return segments.filter((segment) =>
    speakers === 'me' ? segment.speaker === 'me' : segment.speaker !== 'me'
  )
}

function translationDisplayLang(segment: TranscriptSegment, langs: ViewLangs): Lang | undefined {
  return segment.speaker === 'me' ? resolveMeetingLang(segment, langs.meetingLang) : langs.myLang
}

/** この発話に訳の行が存在しうるか(訳先があり原文言語と異なる)。訳＋原文形式でしか意味を持たない。 */
export function hasTranslationSlot(segment: TranscriptSegment, langs: ViewLangs): boolean {
  const target = translationDisplayLang(segment, langs)
  return target !== undefined && target !== segment.lang
}

export function transcriptLines(
  segment: TranscriptSegment,
  format: TranscriptDisplayFormat,
  langs: ViewLangs
): ViewLine[] {
  const original = originalLine(segment)
  if (format === 'original') return [original]

  const target = translationDisplayLang(segment, langs)
  if (!target || target === segment.lang) return [original]
  const translated = slot(segment, target)
  if (!translated) return [original]
  if (!segment.isFinal && translated.text === null) return [original]
  return [translated, original]
}

/**
 * S77-1: まとまり(turn)の区切り規則。
 * 前提(CORE-0b): 外国語は聞いたそばから消えるので、読み手は「今の人が続けて言ったこと」を
 * 1段落として目で追い直したい。Apple SpeechAnalyzerの確定は概ね文単位で来るため、
 * 確定境界がそのまま「キリ」になる。段落が際限なく育つと読み直せないので、
 * 読み切れる長さを超えたら**文末で閉じた発話の直後**に区切り、文末が来なくても上界で必ず切る。
 */
export interface TurnBreakRules {
  /** 同じ話者でも、この沈黙を超えたら別段落 */
  gapMs: number
  /** 読み切れる1段落の目安。ここに達したら次の文末で区切る */
  softMaxDurationMs: number
  softMaxChars: number
  /** 文末が来なくても必ず区切る上界 */
  hardMaxDurationMs: number
  hardMaxChars: number
}

/**
 * 調整パラメータ(表示専用。翻訳単位S43-1とは独立に動かしてよい)。
 * 既定は「なるべくまとめる」側に置き、試用で不満が出た方向へ動かす:
 * - 段落が細切れ → gapMs を上げる / softMax を上げる
 * - 段落が壁になる → softMax を下げる(hardMax は soft の2倍を保つ)
 * - 沈黙 5s(owner裁定 2026-09-15): 考えながらの2〜3秒の間は同じ話に含め、一呼吸置いた長さを段落境界にする
 * - 400字: 訳+原文でおよそ12行=発言ログ1画面に収まる塊。60sはその日本語話速相当
 */
export const TURN_BREAK_RULES: TurnBreakRules = {
  gapMs: 5_000,
  softMaxDurationMs: 60_000,
  softMaxChars: 400,
  hardMaxDurationMs: 120_000,
  hardMaxChars: 800
}

export interface TranscriptTurn {
  /** 先頭発話のID(Reactのkey・E2Eの参照用) */
  id: string
  speaker: string
  segments: TranscriptSegment[]
}

const endsAtSentenceEnd = (text: string): boolean => {
  const trimmed = text.trimEnd()
  return trimmed.length > 0 && isSentenceEnd(trimmed[trimmed.length - 1])
}

function breaksTurn(turn: TranscriptTurn, next: TranscriptSegment, rules: TurnBreakRules): boolean {
  if (turn.speaker !== next.speaker) return true
  const last = turn.segments[turn.segments.length - 1]
  if (next.startMs - (last.endMs ?? last.startMs) > rules.gapMs) return true
  const first = turn.segments[0]
  const chars = turn.segments.reduce((sum, segment) => sum + segment.text.length, 0)
  // 上界: nextを足すと超えるなら足さない(段落は必ず上界内)
  if ((next.endMs ?? next.startMs) - first.startMs > rules.hardMaxDurationMs ||
    chars + next.text.length > rules.hardMaxChars) return true
  // 読み切れる長さに達した段落は、文末で閉じた発話の直後(=次の発話の前)で区切る
  if ((last.endMs ?? last.startMs) - first.startMs > rules.softMaxDurationMs || chars > rules.softMaxChars) {
    return endsAtSentenceEnd(last.text)
  }
  return false
}

/** 表示順のsegment列を、同じ話者の続けての発話ごとに畳む。データは共有し複製しない。 */
export function groupTranscriptTurns(
  segments: readonly TranscriptSegment[],
  rules: TurnBreakRules = TURN_BREAK_RULES
): TranscriptTurn[] {
  const turns: TranscriptTurn[] = []
  for (const segment of segments) {
    const current = turns[turns.length - 1]
    if (current && !breaksTurn(current, segment, rules)) {
      current.segments.push(segment)
      continue
    }
    turns.push({ id: segment.id, speaker: segment.speaker, segments: [segment] })
  }
  return turns
}

export interface TurnCell {
  segment: TranscriptSegment
  line: ViewLine
}

/**
 * 1つのturnを「上段(訳。訳先が無い発話は原文)」と「下段(訳先がある発話の原文)」の2段落へ射影する。
 * 各cellは`transcriptLines`の行そのものなので、暫定・生成中・失敗の状態は行モードと同じ意味を保つ。
 */
export function turnParagraphs(
  turn: TranscriptTurn,
  format: TranscriptDisplayFormat,
  langs: ViewLangs
): { primary: TurnCell[]; secondary: TurnCell[] } {
  const primary: TurnCell[] = []
  const secondary: TurnCell[] = []
  for (const segment of turn.segments) {
    const translated = format === 'translated_with_original' && hasTranslationSlot(segment, langs)
    for (const line of transcriptLines(segment, format, langs)) {
      ;(translated && line.isOriginal ? secondary : primary).push({ segment, line })
    }
  }
  return { primary, secondary }
}
