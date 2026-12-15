export const MINUTES_DETAIL_LEVELS = ['concise', 'standard', 'detailed'] as const

export type MinutesDetail = (typeof MINUTES_DETAIL_LEVELS)[number]

/** 狭いLiveペインとファイル向け生成の用途別既定値。 */
export const LIVE_MINUTES_DEFAULT_DETAIL: MinutesDetail = 'concise'
export const EXPORTED_MINUTES_DETAIL: MinutesDetail = 'detailed'

export const MINUTES_DETAIL_LABEL: Record<MinutesDetail, string> = {
  concise: '簡潔',
  standard: '標準',
  detailed: '詳細'
}

export function isMinutesDetail(value: unknown): value is MinutesDetail {
  return typeof value === 'string' && (MINUTES_DETAIL_LEVELS as readonly string[]).includes(value)
}

/** S49-2: Live投影の記述粒度。手動エクスポートはS49-3で常に詳細。 */
export function minutesDetailInstruction(detail: MinutesDetail): string {
  switch (detail) {
    case 'concise':
      return '記述粒度は簡潔。会話全体の各話題を保持し、各話題の要点・結論を1文にする。'
    case 'detailed':
      return '記述粒度は詳細。会話全体の各話題を保持する。背景・対立点・根拠・条件・担当・期限を、発言ログに根拠がある範囲で残す。'
    default:
      return '記述粒度は標準。会話全体の各話題を保持する。主要な背景と結論が分かる1〜2文にする。'
  }
}

export function minutesDetailMaxCompletionTokens(detail: MinutesDetail): number {
  if (detail === 'concise') return 400
  if (detail === 'detailed') return 1_200
  return 700
}

export function minutesDocumentMaxCompletionTokens(detail: MinutesDetail): number {
  if (detail === 'concise') return 700
  if (detail === 'detailed') return 3_000
  return 1_500
}
