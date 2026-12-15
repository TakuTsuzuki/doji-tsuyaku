/**
 * 通訳機能(逐次 / 同時 / listen)の開始ゲートの結果と、その利用者向け文言の**唯一の正本**。
 *
 * AP-103: 同時通訳スイッチの「押せる」表示は Boost 状態だけから導出され、開始ゲート
 * (言語ペア・資格情報・利用枠・NinjaMic)は別の正本で拒否していた。拒否は一過性の
 * 文言だけで、利用者には「押しても切り替わらない」に見えた(実地 2026-09-20)。
 * main の案内文と renderer のスイッチ理由は、この表から同じ文言を引く。
 */
import { uiText } from './uiLanguage'
import type { UiLanguage } from './types'

export type TranslationFeature = 'listen' | 'consecutive' | 'simultaneous'
export type TranslationPath = 'local' | 'cloud'

export type TranslationGuardReason =
  | 'other_language_missing'
  | 'same_language_pair'
  | 'pair_unavailable'
  | 'credential_missing'
  | 'quota_exhausted'
  | 'grace'
  | 'recovery_pending'
  | 'quota_unavailable'
  | 'ninjamic_unavailable'
  | 'model_missing'
  | 'preferences_unreadable'
  | 'local_language_download_required'
  | 'local_language_status_unknown'
  /** 押下後にしか分からない失敗(AP-103 follow-up)。スイッチは押せるまま、理由を残す */
  | 'route_lease_busy'
  | 'route_driver_outdated'
  | 'route_unavailable'
  | 'start_failed'
  /** 成立後の停止(監査 2026-09-29)。開始の失敗と取り違えない: 経路の喪失 / マイク取り込みの喪失 / 接続の喪失 */
  | 'live_route_lost'
  | 'live_input_lost'
  | 'live_connection_lost'

export type TranslationGuardAction =
  | 'select_other_language'
  | 'switch_path_or_language'
  | 'configure_api_key'
  | 'open_billing'
  | 'show_grace'
  | 'show_recovery_spinner'
  | 'suggest_local_fallback'
  | 'rerun_ninjamic_diagnostics'
  | 'download_model'
  | 'repair_preferences'
  | 'download_local_language'
  | 'retry_local_language_check'
  | 'retry'

export type TranslationFeatureAvailability =
  | { readonly available: true }
  | {
      readonly available: false
      readonly reason: TranslationGuardReason
      readonly action: TranslationGuardAction
      /** true = 押し直せば解決しうる(前回の押下の失敗)。スイッチは有効のまま理由だけ出す */
      readonly retryable?: boolean
    }

const TEXT = {
  other_language_missing: {
    ja: '相手の言語を選ぶと通訳を利用できます。録音と文字起こしは継続します。',
    en: 'Choose the other party\'s language to use interpretation. Recording and transcription continue.',
    outsideMeeting: { ja: '相手の言語を選ぶと通訳を利用できます。', en: 'Choose the other party\'s language to use interpretation.' }
  },
  same_language_pair: {
    ja: '相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。録音と文字起こしは継続します。',
    en: 'The two languages are the same, so interpretation is not needed (minutes mode). Recording and transcription continue.',
    outsideMeeting: { ja: '相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。', en: 'The two languages are the same, so interpretation is not needed (minutes mode).' }
  },
  pair_unavailable: {
    ja: 'この言語ペアの通訳は現在の処理経路では利用できません。',
    en: 'Interpretation for this language pair is not available on the current processing path.'
  },
  credential_missing: {
    ja: 'クラウド通訳にはAPIキーまたはログインが必要です。設定を確認してください。',
    en: 'Cloud interpretation needs an API key or sign-in. Check Settings.'
  },
  quota_exhausted: {
    ja: 'クラウド利用枠を使い切りました。録音と文字起こしは継続します。',
    en: 'The cloud allowance is used up. Recording and transcription continue.',
    outsideMeeting: { ja: 'クラウド利用枠を使い切りました。', en: 'The cloud allowance is used up.' }
  },
  grace: {
    ja: 'クラウド利用枠の猶予状態を確認してください。録音と文字起こしは継続します。',
    en: 'Check the grace status of the cloud allowance. Recording and transcription continue.',
    outsideMeeting: { ja: 'クラウド利用枠の猶予状態を確認してください。', en: 'Check the grace status of the cloud allowance.' }
  },
  recovery_pending: {
    ja: 'クラウド利用枠を更新しています。録音と文字起こしは継続します。',
    en: 'Refreshing the cloud allowance. Recording and transcription continue.',
    outsideMeeting: { ja: 'クラウド利用枠を更新しています。', en: 'Refreshing the cloud allowance.' }
  },
  quota_unavailable: {
    ja: 'クラウド利用枠を確認できないため通訳を開始できません。録音と文字起こしは継続します。',
    en: 'Interpretation cannot start because the cloud allowance could not be verified. Recording and transcription continue.',
    outsideMeeting: { ja: 'クラウド利用枠を確認できないため通訳を開始できません。', en: 'Interpretation cannot start because the cloud allowance could not be verified.' }
  },
  ninjamic_unavailable: {
    ja: 'NinjaMicの送出診断を確認できないため逐次通訳を開始できません。録音と文字起こしは継続します。',
    en: 'Consecutive interpretation cannot start because the NinjaMic output check failed. Recording and transcription continue.',
    outsideMeeting: { ja: 'NinjaMicの送出診断を確認できないため逐次通訳を開始できません。', en: 'Consecutive interpretation cannot start because the NinjaMic output check failed.' }
  },
  model_missing: {
    ja: '音声認識モデルの準備完了後に通訳を再試行してください。録音は継続します。',
    en: 'Retry interpretation after the speech model is ready. Recording continues.'
  },
  preferences_unreadable: {
    ja: '言語設定を読み取れないため通訳を開始できません。録音と文字起こしは継続します。',
    en: 'Interpretation cannot start because the language settings could not be read. Recording and transcription continue.',
    outsideMeeting: { ja: '言語設定を読み取れないため通訳を開始できません。', en: 'Interpretation cannot start because the language settings could not be read.' }
  },
  local_language_download_required: {
    ja: 'ローカル翻訳の言語データを準備してください。',
    en: 'Prepare the on-device translation language data.'
  },
  local_language_status_unknown: {
    ja: 'ローカル翻訳の状態を確認できません。設定から再確認してください。',
    en: 'The on-device translation status could not be verified. Check again from Settings.'
  },
  route_lease_busy: {
    ja: '別の通訳プロセスが仮想マイクを使用中のため、通訳を開始できませんでした。もう一度お試しください。',
    en: 'Another interpreter process is using the virtual microphone, so interpretation could not start. Try again.'
  },
  route_driver_outdated: {
    ja: '仮想マイクのドライバが古いため、通訳を開始できませんでした。ドライバを更新してください。',
    en: 'The virtual microphone driver is outdated, so interpretation could not start. Update the driver.'
  },
  route_unavailable: {
    ja: '仮想マイクへ切り替えられなかったため、通訳を開始できませんでした。もう一度お試しください。',
    en: 'Could not switch to the virtual microphone, so interpretation could not start. Try again.'
  },
  start_failed: {
    ja: '通訳を開始できませんでした。もう一度お試しください。',
    en: 'Interpretation could not start. Try again.'
  },
  live_route_lost: {
    ja: '仮想マイクの経路を保てなくなったため、同時通訳を停止しました。もう一度お試しください。',
    en: 'The virtual microphone route was lost, so simultaneous interpretation stopped. Try again.'
  },
  live_input_lost: {
    ja: 'マイクの取り込みを再開できなかったため、同時通訳を停止しました。もう一度お試しください。',
    en: 'Microphone capture could not resume, so simultaneous interpretation stopped. Try again.'
  },
  live_connection_lost: {
    ja: '同時通訳の接続を再開できなかったため、停止しました。もう一度お試しください。',
    en: 'The simultaneous interpretation connection could not be restored, so it stopped. Try again.'
  }
} as const satisfies Record<TranslationGuardReason, GuardCopy>

interface GuardCopy {
  readonly ja: string
  readonly en: string
  /**
   * 会議(録音・文字起こし)が動いていないときの文。本文の「録音と文字起こしは継続します」を落としただけで、
   * 理由の文は同じ。発話アシストは会議なしでも使えるため、動いていない録音を「継続します」と書かない(S4-7)
   */
  readonly outsideMeeting?: { readonly ja: string; readonly en: string }
}

export const TRANSLATION_GUARD_REASONS = Object.keys(TEXT) as readonly TranslationGuardReason[]

/**
 * @param options.meetingActive 会議(Listen)が動いているか。false なら「録音と文字起こしは継続します」を付けない。
 *   既定 true = 従来の文(ヘッダーの注釈は会議中だけ出す)
 */
export function translationGuardText(
  reason: TranslationGuardReason,
  language: UiLanguage = 'ja',
  options: { readonly meetingActive?: boolean } = {}
): string {
  const value: GuardCopy = TEXT[reason]
  const copy = options.meetingActive === false && value.outsideMeeting ? value.outsideMeeting : value
  return uiText(language, copy.ja, copy.en)
}

/** 押下後の失敗を、スイッチに残す理由へ写す(Route の理由 → 閉じた理由。それ以外は start_failed) */
export function startFailureGuard(routeReason: string | null): Extract<TranslationFeatureAvailability, { available: false }> {
  const reason: TranslationGuardReason =
    routeReason === 'audio_route_lease_busy' ? 'route_lease_busy'
      : routeReason === 'audio_route_driver_outdated' ? 'route_driver_outdated'
        : routeReason ? 'route_unavailable' : 'start_failed'
  return { available: false, reason, action: 'retry', retryable: true }
}

/**
 * 成立後に同時通訳を止めた理由を、スイッチに残す理由へ写す(監査 2026-09-29)。開始の失敗(startFailureGuard)と
 * 分けるのは、既定入力の切替は成功して live が動いた後の停止を「切り替えられなかった・開始できなかった」と
 * 書くと、利用者が仮想マイクの設定という誤った原因を調べるため
 */
export function liveLostGuard(lostReason: string): Extract<TranslationFeatureAvailability, { available: false }> {
  const reason: TranslationGuardReason =
    lostReason.startsWith('audio_route_') ? 'live_route_lost'
      : lostReason === 'live-input-lost' ? 'live_input_lost'
        : 'live_connection_lost'
  return { available: false, reason, action: 'retry', retryable: true }
}
