import { uiText } from '@shared/uiLanguage'
import { translationGuardText, type TranslationFeatureAvailability, type TranslationGuardAction } from '@shared/translationGuard'
import type { UiLanguage } from '@shared/types'
export interface MeetingScope {
  readonly generation: number
  readonly meetingId: string | null
}

export type BoostEntry =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly proofRevision: string; readonly checkedAt: string }
  | {
      readonly kind: 'action_required'
      readonly action: 'login' | 'accept_consent' | 'contact_support'
      readonly secondaryAction?: never
      readonly cause?: never
    }
  | {
      readonly kind: 'action_required'
      readonly action: 'configure_provider'
      /** S66-1: missing credential and rejected credential need different sentences. Absent = missing. */
      readonly cause?: 'credential_missing' | 'credential_rejected'
      readonly secondaryAction?: never
    }
  | {
      readonly kind: 'action_required'
      readonly action: 'add_time'
      readonly secondaryAction: 'view_plans'
      readonly cause?: never
    }
  | {
      readonly kind: 'unavailable'
      /**
       * S66-1: `offline` = this machine has no network; `service_unavailable` = provider/relay unreachable.
       * S66-5(AP-91): `credential_locked` = 保存済みキーは在るがOSのキーチェーンから読み出せない
       * (許可ダイアログ未応答・ACL不一致)。「未設定」と混ぜると利用者が入れ直す無駄足になる。
       */
      readonly reason: 'offline' | 'service_unavailable' | 'verification_failed' | 'credential_locked'
      readonly retry: 'bounded' | 'manual'
    }

/**
 * S66-1: every reason Boost is not delivering cloud processing right now, as one closed union.
 * `entry` = refused before admission (local + entry), `degraded` = after fresh-proof admission,
 * `leaving` = shutdown could not be verified. The union is the only source for the sentence and
 * the single action shown next to the Boost control.
 */
export type BoostEntryBlockedReason =
  | 'provider_credential_missing'
  | 'provider_credential_rejected'
  /** S66-5: キーは保存済みだがキーチェーンから読み出せない(許可待ち/拒否)。 */
  | 'provider_credential_locked'
  | 'signed_out'
  | 'consent_required'
  | 'no_allowance'
  | 'account_blocked'
  | 'offline'
  | 'provider_unreachable'
  | 'verification_failed'

export type BoostBlocker =
  | { readonly stage: 'entry'; readonly reason: BoostEntryBlockedReason }
  | { readonly stage: 'degraded'; readonly reason: BoostDegradedReason }
  | { readonly stage: 'leaving'; readonly reason: 'cleanup_unverified' }

export type BoostAction =
  | 'enter'
  | 'login'
  | 'add_time'
  | 'accept_consent'
  | 'configure_provider'
  | 'contact_support'
  | 'retry'
  | 'leave'
  | 'none'

export type BoostAvailability =
  | { readonly kind: 'checking' }
  | { readonly kind: 'available' }
  | { readonly kind: 'transitioning' }
  | {
      readonly kind: 'blocked'
      readonly blocker: BoostBlocker
      /** One plain sentence: what is wrong. */
      readonly message: string
      /** The single action that resolves it, dispatched through the Boost control. */
      readonly action: Exclude<BoostAction, 'none' | 'enter'>
      readonly actionLabel: string
    }

export type ProcessingLaneRuntime = 'idle' | 'local' | 'cloud' | 'unavailable' | 'stopping'

export interface CoreLaneSnapshot {
  readonly remoteStt: ProcessingLaneRuntime
  readonly myStt: ProcessingLaneRuntime
  readonly translation: ProcessingLaneRuntime
  readonly minutes: ProcessingLaneRuntime
}

export type SimultaneousRuntime =
  | 'hidden'
  | 'off'
  | 'starting'
  | 'on'
  | 'stopping'
  | 'recovery_required'

export interface AdmissionProof {
  readonly revision: string
  readonly checkedAt: string
}

export interface AllowancePresentation {
  readonly remainingSeconds: number | null
  readonly computedAt: string | null
}

export type BoostDegradedReason =
  | 'connection_failed'
  | 'service_unavailable'
  | 'quota_exhausted'
  | 'consent_required'
  | 'account_blocked'
  | 'provider_unavailable'
  | 'minutes_unavailable'
  /** S66-3: the platform cannot extend the forwarding reservation (cost ceiling / exposure gate). */
  | 'cost_ceiling'
  /** S66-3: transient reservation failure on the server; it announces recovery itself. */
  | 'reserve_failed'

export type MeetingProcessingState =
  | {
      readonly kind: 'local'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly entry: BoostEntry
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'hidden'
    }
  | {
      readonly kind: 'boost_admitting'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly stage: 'checking' | 'awaiting_confirmation' | 'resuming_intent'
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'hidden'
    }
  | {
      readonly kind: 'boost_ready'
      readonly scope: MeetingScope
      readonly meeting: 'idle'
      readonly proof: AdmissionProof
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off'
    }
  | {
      readonly kind: 'boost_starting'
      readonly scope: MeetingScope
      readonly meeting: 'active'
      readonly proof: AdmissionProof
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off'
    }
  | {
      readonly kind: 'boost_active'
      readonly scope: MeetingScope
      readonly meeting: 'active'
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
      readonly allowance: AllowancePresentation
      readonly intentId: string
    }
  | {
      readonly kind: 'boost_degraded'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly reason: BoostDegradedReason
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
      readonly recovery: 'automatic_bounded' | 'after_user_action' | 'none'
      readonly intentId: string
    }
  | {
      readonly kind: 'boost_leaving'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active' | 'ending'
      readonly cause: 'user' | 'meeting_ended' | 'logout' | 'authority_lost'
      readonly cleanup: 'pending' | 'retry_required'
      readonly pending: ReadonlyArray<'audio_route' | 'simultaneous' | 'cloud_session' | 'retry' | 'account'>
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off' | 'stopping'
    }

export interface ProcessingPresentation {
  readonly boostPressed: boolean
  readonly boostBusy: boolean
  readonly tone: 'neutral' | 'active' | 'warning'
  readonly status: string
  readonly boostDetail: string
  readonly boostAction: BoostAction
  /** S66-1: non-null exactly when Boost is blocked; same sentence/action as `boostDetail`/`boostAction`. */
  readonly boostReason: Extract<BoostAvailability, { kind: 'blocked' }> | null
  readonly simultaneousVisible: boolean
  readonly simultaneousEnabled: boolean
  readonly simultaneousReason: string | null
  /** AP-103: 開始ゲートが拒否しているときの 1 クリック導線(言語ペア由来なら相手言語の選択へ) */
  readonly simultaneousGuardAction: TranslationGuardAction | null
}

export const IDLE_LOCAL_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'idle', myStt: 'idle', translation: 'idle', minutes: 'idle'
})

export const ACTIVE_LOCAL_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local'
})

export const ACTIVE_CLOUD_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'cloud', myStt: 'cloud', translation: 'cloud', minutes: 'cloud'
})


export function meetingScope(generation = 0, meetingId: string | null = null): MeetingScope {
  return { generation, meetingId }
}

export function localProcessing(
  entry: BoostEntry,
  scope: MeetingScope = meetingScope(),
  meeting: 'idle' | 'active' = scope.meetingId === null ? 'idle' : 'active'
): Extract<MeetingProcessingState, { kind: 'local' }> {
  return {
    kind: 'local', scope, meeting, entry,
    lanes: meeting === 'active' ? ACTIVE_LOCAL_LANES : IDLE_LOCAL_LANES,
    simultaneous: 'hidden'
  }
}

export function boostSelected(state: MeetingProcessingState): boolean {
  return state.kind !== 'local' && state.kind !== 'boost_admitting'
}

export function boostBusy(state: MeetingProcessingState): boolean {
  return state.kind === 'boost_admitting' ||
    (state.kind === 'boost_leaving' && state.cleanup === 'pending')
}

export function effectiveProcessingMode(state: MeetingProcessingState): 'local' | 'cloud' {
  return state.kind === 'boost_active' ? 'cloud' : 'local'
}

function coreAudioLanesRunning(lanes: CoreLaneSnapshot): boolean {
  return [lanes.remoteStt, lanes.myStt, lanes.translation].every((lane) => lane === 'local' || lane === 'cloud')
}

type Language = UiLanguage
type BlockedAvailability = Extract<BoostAvailability, { kind: 'blocked' }>

const localized = (language: Language) => uiText.bind(null, language)

function entryBlocker(entry: BoostEntry): BoostEntryBlockedReason | null {
  if (entry.kind === 'checking' || entry.kind === 'ready') return null
  if (entry.kind === 'unavailable') {
    if (entry.reason === 'offline') return 'offline'
    if (entry.reason === 'service_unavailable') return 'provider_unreachable'
    if (entry.reason === 'credential_locked') return 'provider_credential_locked'
    return 'verification_failed'
  }
  switch (entry.action) {
    case 'configure_provider':
      return entry.cause === 'credential_rejected' ? 'provider_credential_rejected' : 'provider_credential_missing'
    case 'login': return 'signed_out'
    case 'accept_consent': return 'consent_required'
    case 'add_time': return 'no_allowance'
    case 'contact_support': return 'account_blocked'
  }
}

function entryBlockedCopy(
  reason: BoostEntryBlockedReason,
  language: Language
): Pick<BlockedAvailability, 'message' | 'action' | 'actionLabel'> {
  const t = localized(language)
  switch (reason) {
    case 'provider_credential_missing':
      return { message: t('APIキーが未設定です', 'No API key is set'), action: 'configure_provider', actionLabel: t('設定を開く', 'Open settings') }
    case 'provider_credential_rejected':
      return { message: t('APIキーが受け付けられません', 'The API key was rejected'), action: 'configure_provider', actionLabel: t('設定を開く', 'Open settings') }
    case 'provider_credential_locked':
      // 入れ直しても直らない。必要なのはキーチェーンの許可(「常に許可」)だけ。
      return {
        message: t('APIキーをキーチェーンから読み出せません(アクセス許可が必要です)', 'The API key cannot be read from the keychain (access must be allowed)'),
        action: 'retry',
        actionLabel: t('もう一度読み出す', 'Try again')
      }
    case 'signed_out':
      return { message: t('サインインしていません', 'You are signed out'), action: 'login', actionLabel: t('サインイン', 'Sign in') }
    case 'consent_required':
      return { message: t('利用条件の確認が必要です', 'The current terms must be accepted'), action: 'accept_consent', actionLabel: t('条件を確認', 'Review terms') }
    case 'no_allowance':
      return { message: t('利用時間が残っていません', "No Cloud time remains"), action: 'add_time', actionLabel: t('利用時間を追加', 'Add time') }
    case 'account_blocked':
      return { message: t('アカウントの確認が必要です', 'Your account needs attention'), action: 'contact_support', actionLabel: t('サポートへ', 'Contact support') }
    case 'offline':
      return { message: t('ネットワークに接続できません', 'No network connection'), action: 'retry', actionLabel: t('再確認', 'Check again') }
    case 'provider_unreachable':
      return { message: t('クラウドに接続できません', 'The cloud service is unreachable'), action: 'retry', actionLabel: t('再確認', 'Check again') }
    case 'verification_failed':
      return { message: t('利用可否を確認できませんでした', "Cloud access could not be verified"), action: 'retry', actionLabel: t('再確認', 'Check again') }
  }
}

function degradedBlockedCopy(
  state: Extract<MeetingProcessingState, { kind: 'boost_degraded' }>,
  language: Language
): Pick<BlockedAvailability, 'message' | 'action' | 'actionLabel'> {
  const t = localized(language)
  const leave = { action: 'leave' as const, actionLabel: t('通常のオンライン処理へ戻す', 'Return to standard online') }
  const retry = { action: 'retry' as const, actionLabel: t('再接続', 'Reconnect') }
  switch (state.reason) {
    case 'quota_exhausted':
      return { message: t('利用枠がありません', 'No cloud allowance remains'), action: 'add_time', actionLabel: t('利用時間を追加', 'Add time') }
    case 'consent_required':
      return { message: t('現在の利用条件への同意が必要です', 'The current terms must be accepted'), action: 'retry', actionLabel: t('条件を確認', 'Review terms') }
    case 'account_blocked':
      return { message: t('アカウントの確認が必要です', 'Your account needs attention'), action: 'contact_support', actionLabel: t('サポートへ', 'Contact support') }
    case 'provider_unavailable':
      // AP-97: BYOK/relay の provider 失敗は利用者が「再接続」で引き直せる。サポート導線は account_blocked 専用
      return { message: t('クラウド処理を利用できません', 'The cloud provider is unavailable'), ...(state.recovery === 'after_user_action' ? retry : leave) }
    case 'minutes_unavailable':
      // 自動再試行が尽きたら「再確認しています」と言い続けない(AP-94 follow-up)
      return state.recovery === 'after_user_action'
        ? { message: t('クラウド議事録を利用できません', 'Cloud minutes are unavailable'), ...retry }
        : { message: t('クラウド議事録の利用可否を再確認しています', 'Rechecking cloud minutes availability'), ...leave }
    case 'connection_failed':
      return { message: t('接続を確認しています', 'Checking the connection'), ...(state.recovery === 'after_user_action' ? retry : leave) }
    case 'service_unavailable':
      // S66-1: distinct from connection_failed (a reachable relay that refused or broke the protocol).
      return { message: t('クラウドサービスを利用できず通常のオンライン処理で続けています', 'The cloud service is unavailable; continuing standard online'), ...(state.recovery === 'after_user_action' ? retry : leave) }
    case 'cost_ceiling':
      return { message: t('クラウド処理が上限に達したため通常のオンライン処理で続けています', 'Cloud processing hit its capacity limit; continuing standard online'), ...leave }
    case 'reserve_failed':
      return { message: t('クラウド利用枠を確保できないため通常のオンライン処理で続けています', 'Cloud allowance could not be reserved; continuing standard online'), ...leave }
  }
}

/**
 * S66-1: the one pure selector that turns the processing snapshot into "can Boost be used, and if not,
 * which closed reason, which sentence, which action". Header, settings, and status derive from this.
 */
export function boostAvailability(state: MeetingProcessingState, language: Language = 'ja'): BoostAvailability {
  const t = localized(language)
  if (state.kind === 'local') {
    if (state.entry.kind === 'checking') return { kind: 'checking' }
    const reason = entryBlocker(state.entry)
    if (reason === null) return { kind: 'available' }
    return { kind: 'blocked', blocker: { stage: 'entry', reason }, ...entryBlockedCopy(reason, language) }
  }
  if (state.kind === 'boost_admitting') return { kind: 'transitioning' }
  if (state.kind === 'boost_degraded') {
    return {
      kind: 'blocked', blocker: { stage: 'degraded', reason: state.reason },
      ...degradedBlockedCopy(state, language)
    }
  }
  if (state.kind === 'boost_leaving') {
    if (state.cleanup !== 'retry_required') return { kind: 'transitioning' }
    return {
      kind: 'blocked', blocker: { stage: 'leaving', reason: 'cleanup_unverified' },
      message: t("クラウドの停止確認が完了していません", "Cloud shutdown could not be verified"),
      action: 'leave', actionLabel: t('停止を再試行', 'Retry shutdown')
    }
  }
  return { kind: 'available' }
}

/**
 * AP-103: 「押せる」表示と開始ゲートの正本を 1 つにする。Boost 状態が同時通訳を許しても、
 * 開始ゲート(`simultaneousGuard`)が拒否する間はスイッチを無効にし、その理由を出す。
 * `guard` が未計算(undefined)のときは Boost 状態だけで決める(起動直後の一瞬だけ)。
 */
export function processingPresentation(
  state: MeetingProcessingState,
  language: Language = 'ja',
  guard?: TranslationFeatureAvailability
): ProcessingPresentation {
  const view = { ...processingPresentationWithoutGuard(state, language), simultaneousGuardAction: null }
  if (!guard || guard.available || !view.simultaneousVisible || !view.simultaneousEnabled) return view
  return {
    ...view,
    // 押下後の失敗(retryable)は押し直しが対処なので、スイッチは有効のまま理由だけ残す
    simultaneousEnabled: guard.retryable === true,
    simultaneousReason: translationGuardText(guard.reason, language),
    simultaneousGuardAction: guard.action
  }
}

/**
 * D-4/CORE-7: オーバーフローメニューの「同時通訳」項目。ヘッダーのスイッチと同じ selector(processingPresentation)から導く。
 * - liveAvailable: いま開始できる(Boost 選択中かつ開始ゲートを通る)
 * - liveRequiresBoost: Boost が未選択で、項目は Boost の入場導線を開く(ゲートの拒否を Boost 導線へすり替えない)
 */
export function simultaneousMenuState(
  state: MeetingProcessingState,
  guard: TranslationFeatureAvailability | undefined,
  context: { readonly listening: boolean; readonly live: boolean }
): { live: boolean; liveAvailable: boolean; liveRequiresBoost: boolean } {
  const view = processingPresentation(state, 'ja', guard)
  const liveAvailable = context.listening && (context.live || (view.simultaneousVisible && view.simultaneousEnabled))
  return {
    live: context.live,
    liveAvailable,
    liveRequiresBoost: context.listening && !context.live && !view.simultaneousVisible
  }
}

function processingPresentationWithoutGuard(
  state: MeetingProcessingState,
  language: Language = 'ja'
): Omit<ProcessingPresentation, 'simultaneousGuardAction'> {
  const t = localized(language)
  const availability = boostAvailability(state, language)
  const boostReason = availability.kind === 'blocked' ? availability : null
  if (state.kind === 'local') {
    return {
      boostPressed: false, boostBusy: state.entry.kind === 'checking', tone: 'neutral',
      status: state.entry.kind === 'unavailable'
        ? state.meeting === 'active'
          ? t("クラウドの利用可否を確認できません・通常のオンライン処理で継続中", "Cloud access could not be verified; continuing standard online")
          : t("クラウドは現在利用できません", "Cloud is currently unavailable")
        : state.meeting === 'active'
          ? t('通常のオンライン処理', 'Standard online processing')
          : t('開始するとオンラインで処理します', 'Starts with standard online processing'),
      boostDetail: boostReason
        ? boostReason.message
        : state.entry.kind === 'checking'
          ? t('利用可否を確認中', "Checking Cloud availability")
          : t('この会議だけ高性能クラウドを利用', 'Use high-performance cloud processing for this meeting'),
      boostAction: boostReason ? boostReason.action : state.entry.kind === 'checking' ? 'none' : 'enter',
      boostReason,
      simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_admitting') {
    return {
      boostPressed: false, boostBusy: true, tone: 'neutral',
      status: state.stage === 'awaiting_confirmation'
        ? t("クラウドの確認待ち・通常のオンライン処理のままです", "Waiting for Cloud confirmation; still standard online")
        : state.meeting === 'active'
          ? t("クラウドの利用可否を確認中・通常のオンライン処理で継続中", "Checking Cloud access; continuing standard online")
          : t("クラウドの利用可否を確認しています", "Checking Cloud access"),
      boostDetail: t('確認が終わるまで音声通訳は開始しません', 'Voice interpreting will not start until checks finish'),
      boostAction: 'none', boostReason: null,
      simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_ready') {
    return {
      boostPressed: true, boostBusy: false, tone: 'active',
      status: t("クラウド準備済み・会議開始後にクラウド処理", "Cloud ready; cloud processing starts with the meeting"),
      boostDetail: t('まだ利用枠は使用していません', 'Allowance is not being used yet'),
      boostAction: 'leave', boostReason: null, simultaneousVisible: true, simultaneousEnabled: false,
      simultaneousReason: t('会議を開始すると利用できます', 'Available after the meeting starts')
    }
  }
  if (state.kind === 'boost_starting') {
    return {
      boostPressed: true, boostBusy: true, tone: 'active',
      status: t("クラウドを開始しています・クラウド処理はまだ開始していません", "Starting Cloud; cloud processing has not started yet"),
      boostDetail: t('接続完了まで通常のオンライン処理で処理します', 'Processing remains standard online until connected'),
      boostAction: 'leave', boostReason: null, simultaneousVisible: true, simultaneousEnabled: false,
      simultaneousReason: t('クラウド接続の完了を待っています', 'Waiting for the cloud connection')
    }
  }
  if (state.kind === 'boost_active') {
    const minutes = state.allowance.remainingSeconds === null
      ? null
      : Math.max(0, Math.floor(state.allowance.remainingSeconds / 60))
    return {
      boostPressed: true, boostBusy: false, tone: 'active', status: t('クラウド処理中', 'Cloud processing'),
      boostDetail: minutes === null
        ? t('利用枠を使用中', 'Using cloud allowance')
        : t("残り約{0}分", "About {0} min left", { 0: minutes }),
      boostAction: 'leave', boostReason: null,
      simultaneousVisible: true, simultaneousEnabled: true, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_degraded') {
    const allCloudStopped = Object.values(state.lanes).every((lane) => lane !== 'cloud')
    const minutesLaneOnlyDegraded = state.reason === 'minutes_unavailable' &&
      coreAudioLanesRunning(state.lanes) && state.lanes.minutes !== 'cloud'
    const minutesOnDeviceFallback = minutesLaneOnlyDegraded && state.lanes.minutes === 'local'
    return {
      boostPressed: true, boostBusy: false, tone: 'warning',
      status: state.meeting === 'idle'
        ? state.recovery === 'automatic_bounded'
          ? t("クラウドの準備をやり直しています", "Retrying Cloud preparation")
          : t("クラウドは現在利用できません", "Cloud is currently unavailable")
        : minutesOnDeviceFallback
          ? t("クラウドに問題があります・議事録を通常のオンライン処理で継続中", "Cloud has an issue; minutes continue standard online")
          : minutesLaneOnlyDegraded
            ? t("クラウドに問題があります・議事録を現在利用できません", "Cloud has an issue; minutes are currently unavailable")
          : allCloudStopped
          ? t("クラウド一時停止・クラウド処理停止・通常のオンライン処理で継続中", "Cloud paused; cloud processing stopped; continuing standard online")
          : t("クラウドに問題があります・一部を通常のオンライン処理で継続中", "Cloud has an issue; some processing continues standard online"),
      boostDetail: boostReason?.message ?? '',
      boostAction: boostReason?.action ?? 'leave',
      boostReason,
      simultaneousVisible: true, simultaneousEnabled: minutesLaneOnlyDegraded,
      simultaneousReason: minutesLaneOnlyDegraded
        ? null
        : t('復旧後も明示的にオンにしてください', 'Turn it on explicitly after recovery')
    }
  }
  const retryRequired = state.cleanup === 'retry_required'
  return {
    boostPressed: true, boostBusy: !retryRequired, tone: 'warning',
    status: retryRequired
      ? t("クラウドの停止確認が完了していません", "Cloud shutdown could not be verified")
      : t("クラウドを停止中・クラウド処理を終了しています", "Stopping Cloud and ending cloud processing"),
    boostDetail: retryRequired
      ? t('もう一度押して停止を再試行してください', 'Press again to retry shutdown')
      : t('完了後に通常のオンライン処理処理へ戻ります', 'Returns to standard online processing after cleanup'),
    boostAction: retryRequired ? 'leave' : 'none',
    boostReason,
    simultaneousVisible: true, simultaneousEnabled: false,
    simultaneousReason: retryRequired
      ? t('停止確認が必要です', 'Shutdown must be verified')
      : t('停止処理中です', 'Stopping')
  }
}
