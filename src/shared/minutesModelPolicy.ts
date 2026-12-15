/** S60-4: 同一評価を安価な候補から通し、合格した最安構成を採用する。 */
export const MINUTES_CLOUD_EVALUATION_ORDER = [
  'gpt-5.6-luna',
  'gpt-5.6-terra'
] as const

/** 実会議評価を揃えるまでの暫定baseline。最大価格modelを品質の代理にしない。 */
export const MINUTES_CLOUD_BASELINE_MODEL = 'gpt-5.6-terra'

/** Terraの品質gate不合格という比較証拠なしに通常経路へ入れてはならない。 */
export const MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN = ['gpt-5.6-sol'] as const
