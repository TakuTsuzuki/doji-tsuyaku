import type { Lang } from '../types'
import type { SpeakerRoster } from './roster'

/**
 * MINUTES-REBUILD §2: 利用者が選ぶ生成先。cloud = OpenAI キー(Personal)、codex / claude = 利用者自身の
 * サブスクリプションの CLI(S79)。local 以外はどれも全文1回の JSON schema 生成(§3.2)を通る
 */
export type MinutesBackend = 'cloud' | 'local' | 'codex' | 'claude'

export function isMinutesBackend(value: unknown): value is MinutesBackend {
  return value === 'cloud' || value === 'local' || value === 'codex' || value === 'claude'
}

export interface ComposedEntry {
  text: string
  /** 根拠のターン ID(T1…)。描画で segment ID へ展開する */
  turnIds: string[]
}

export interface ComposedTopic {
  title: string
  summary: string
  points: string[]
  turnIds: string[]
}

export interface ComposedAction {
  /** 名簿の表示名か「未定」 */
  owner: string
  task: string
  /** 原文にある期限の言い回しか「未定」 */
  deadline: string
  turnIds: string[]
}

/** 生成器(クラウド / 端末内)が返す構造。表示名は名簿の名前で書かれている */
export interface ComposedMinutes {
  backend: MinutesBackend
  overview: string
  topics: ComposedTopic[]
  decisions: ComposedEntry[]
  actions: ComposedAction[]
  openQuestions: ComposedEntry[]
  /** 私語など議事録に載せないターン(文字起こしには残る) */
  offTopicTurnIds: string[]
  /** 生成が済んでいないターン(端末内で途中停止など)。空が正常 */
  pendingTurnIds: string[]
}

/** 描画直前の不変条件検査の結果(MINUTES-REBUILD §3.4)。直した・捨てた件数 */
export interface MinutesInvariantReport {
  internalSpeakerIds: number
  systemTexts: number
  longHeadings: number
  duplicateSentences: number
  droppedActions: number
}

export interface MinutesDraftMeta {
  stamp: string
  /** 表題(ファイル名にも使う) */
  title: string
  /** 会議開始の壁時計(ms) */
  startedAtMs: number
  durationMin: number
  myLang: Lang
  meetingLang: Lang | 'auto'
  /** 読めた予定の題名 */
  calendarTitle?: string
}

/** 校正ポップアップへ渡す下書き */
export interface MinutesDraft {
  meta: MinutesDraftMeta
  backend: MinutesBackend
  roster: SpeakerRoster
  composed: ComposedMinutes
  markdown: string
  report: MinutesInvariantReport
}

/** 生成先の選択肢(クラウドが使えないときは local だけ) */
export interface MinutesBackendOption {
  backend: MinutesBackend
  available: boolean
  /** codex / claude: 送ることに利用者が同意済みか(未同意なら選んだときに同意を求める=S79-2) */
  consented?: boolean
  /** 使えない理由(キー未設定など)。利用者向け文言 */
  reason?: string
  label: string
}

export type MinutesDraftProgress =
  | { stamp: string; phase: 'preparing' }
  | { stamp: string; phase: 'generating'; done: number; total: number }
  | { stamp: string; phase: 'finishing' }

export type MinutesDraftResult =
  | { ok: true; draft: MinutesDraft }
  | { ok: false; error: string; cancelled?: boolean }

export interface MinutesDraftSaveRequest {
  stamp: string
  /** 校正後の議事録本文(文字起こし全文は main が付け直す) */
  markdown: string
  /** 校正画面で付け直した話者名(内部 ID → 名前)。文字起こし全文の話者表示に使う */
  names?: Record<string, string>
}

export interface MinutesDraftSaveResult {
  ok: boolean
  path?: string
  error?: string
  calendar?: 'written' | 'off' | 'no_note' | 'failed'
  calendarError?: string
}
