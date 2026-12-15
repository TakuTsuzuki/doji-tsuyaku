import { DEFAULT_UI_LAYOUT, type UiLayout } from './cockpitLayout'
import type { MinutesDetail } from './minutesDetail'
import type { SpeechTerminalOutcome } from './speechOutcome'
import type { MeetingProcessingState } from './processingState'
import type { ShortcutBindings } from './shortcuts'
import type { MinutesAgentConsent, MinutesAgentSetting } from './minutesAgent'

/** Core 12 wire language codes. Product IDs zh-Hans/pt-BR are mapped at the boundary. */
export type Lang = 'en' | 'ja' | 'zh' | 'ko' | 'es' | 'fr' | 'de' | 'pt' | 'hi' | 'id' | 'vi' | 'ar'
/** 聞き取り言語の指定('auto'は自動判定) */
export type ListenLang = Lang | 'auto'

/**
 * S20/S30: 翻訳・議事録・通訳音声の処理先。
 * local=音声認識は初回準備するWhisper、翻訳・議事録・読み上げはmacOS機能で端末内処理する。
 */
export type ProcessingMode = 'cloud' | 'local'

/** App chrome language is independent from the languages spoken in a meeting. */
export type UiLanguage = 'en' | 'ja' | 'zh-Hans' | 'ko' | 'es' | 'fr' | 'de' | 'pt-BR' | 'hi' | 'id' | 'vi' | 'ar'
export type UiLanguagePreference = 'system' | UiLanguage

export const LANG_LABEL: Record<ListenLang, string> = {
  en: 'English',
  ja: '日本語',
  zh: '中文',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português do Brasil',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
  ar: 'العربية',
  auto: '自動判定'
}

/** Listen開始時のオプション(UIの言語選択から渡す) */
export interface ListenOptions {
  /** 会議(相手)の言語 */
  meetingLang: ListenLang
  /** 自分の言語(字幕の翻訳先) */
  myLang: Lang
}

/** 確定/途中経過の transcript 1区切り */
export interface TranscriptSegment {
  id: string
  speaker: string // "S1" | "S2" | "me" など
  /** 原文の言語(STTの自動判定結果) */
  lang: ListenLang
  /** 原文(検出言語のまま) */
  text: string
  /** 言語別の訳。日英併記ビューのため、原文以外の日・英は常に生成される */
  translations?: Partial<Record<Lang, string>>
  /** 翻訳表示は実在するジョブ状態だけから導く。未指定=要求されていない。 */
  translationStates?: Partial<Record<Lang, TranslationState>>
  translationOutcomes?: Partial<Record<Lang, TranslationTerminalOutcome>>
  /** Exact terminal effect fact; absence means the segment is not a Speak delivery. */
  speechOutcome?: SpeechTerminalOutcome
  isFinal: boolean
  startMs: number
  endMs?: number
}

export type TranslationState = 'queued' | 'running' | 'done' | 'failed'
export type TranslationTerminalOutcome =
  | { kind: 'translated'; provider: string; textBytes: number }
  | { kind: 'failed'; retryable: boolean; reason: 'dependency-unavailable' | 'rate-limited' | 'unauthorized' | 'invalid-output' | 'adapter-failed' }

/**
 * P20: one canonical terminal result for a meeting.  A bounded timeout is
 * incomplete (the preserved artifacts are still usable); an explicit
 * dependency error is failed.  Both are distinct from complete in every
 * consumer, including stop/logout, history and generated minutes.
 */
export type MeetingFinalizationIssue = Readonly<{
  stage:
    | 'remote-flush'
    | 'my-flush'
    | 'remote-close'
    | 'my-close'
    | 'translation'
    | 'abort'
    | 'quiesce'
    | 'drain'
    | 'recording'
    | 'artifact'
    | 'release'
  kind: 'timeout' | 'error'
  reason: string
}>

export type MeetingFinalizationOutcome =
  | Readonly<{ kind: 'complete'; issues: readonly [] }>
  | Readonly<{ kind: 'incomplete'; issues: readonly MeetingFinalizationIssue[] }>
  | Readonly<{ kind: 'failed'; issues: readonly MeetingFinalizationIssue[] }>

/** 発言ログの表示形式・発話者filter・まとまりは独立した軸として保持する。 */
export type TranscriptDisplayFormat = 'translated_with_original' | 'original'
export type TranscriptSpeakerFilter = 'both' | 'remote' | 'me'
/**
 * S77-1: `utterance`=STT確定1件を1行(既定)。`turn`=同じ話者の続けての発話を
 * 1段落に畳む(段落の区切りは `groupTranscriptTurns` が決める)。データは変えず表示だけの軸。
 */
export type TranscriptGrouping = 'utterance' | 'turn'

export interface TranscriptDisplayPreferences {
  format: TranscriptDisplayFormat
  speakers: TranscriptSpeakerFilter
  grouping: TranscriptGrouping
}

export const DEFAULT_TRANSCRIPT_DISPLAY: TranscriptDisplayPreferences = {
  format: 'translated_with_original',
  speakers: 'both',
  grouping: 'utterance'
}

/**
 * Speakバーの状態遷移。逐次通訳はPTTでidle→recording→translating/speaking→idle、
 * 同時通訳はListenと連動してidle↔live(PTTは使わない)。
 */
export type SpeakTerminalResult =
  | { kind: 'cancelled' }
  /** 収録を始めた後の失敗(話した内容を通訳できなかった)。「もう一度お話しください」はこれだけ */
  | { kind: 'failed' }
  /**
   * S4-7: 収録を始める前に断った・始められなかった(何も録っていない)。
   * guard = 開始ゲートの拒否理由(言語ペア・資格・NinjaMic 等)。absent = 理由を特定できない開始失敗
   */
  | { kind: 'not_started'; guard?: RefusedTranslationGuard }
  | { kind: 'playback'; outcome: SpeechTerminalOutcome }

export type RefusedTranslationGuard = Extract<
  import('./translationGuard').TranslationFeatureAvailability,
  { available: false }
>

export type SpeakState =
  /** preparing = S4-7: 逐次通訳の開始準備中(まだ収録していない)。表示だけの重ね書きで、状態機械の相ではない */
  | { phase: 'idle'; terminal?: SpeakTerminalResult; preparing?: true }
  | { phase: 'recording'; partial: string } // 録音中(自言語のpartial表示)
  | { phase: 'translating'; source: string; partial: string } // Rewriter生成中
  | { phase: 'speaking'; text: string } // TTS送出中
  | {
      phase: 'live'
      text: string // 同時通訳中(最新の出力transcript)
      /** S6-14(v3): 会議アプリが実際に読んでいる入力の判定。absent = まだ観測していない */
      path?: import('./interpreterPath').InterpreterPathView
    }

/** PTT(録音操作)に使うキー。長押し/2回タップ判定はどのキーでも同じ */
export type PttKey = 'fn' | 'rcmd' | 'ropt' | 'rctrl' | 'none'

export const PTT_KEY_LABEL: Record<PttKey, string> = {
  fn: 'Fn(地球儀)キー',
  rcmd: '右 ⌘ Command',
  ropt: '右 ⌥ Option',
  rctrl: '右 ⌃ Control',
  none: '単独キーを使わない'
}

/** R12: 会議ブリーフ(議題・参加者・自分の役割・用語集)。翻訳文脈と議事録に使う */
export interface MeetingBrief {
  agenda: string
  participants: string
  myRole: string
  glossary: Array<{ term: string; translation: string }>
}

/** GUI入力設定。provider keyだけはsafeStorage暗号化blob、その他はsettings.jsonに保存。 */
export interface HotkeyClaimResult {
  state: 'scanned' | 'applied' | 'restored' | 'failed'
  pendingApps?: boolean
  planned: number
  scannedApps: number
  apps: Array<{ bundleId: string; name: string; matches: number; adapter: 'KeyboardShortcuts' | 'AquaVoice87' | 'unsupported'; unrecognized: number; running: boolean }>
  changed: number
  skipped: number
  blocked: string[]
}

export interface UserSettings {
  /** S60-8: absent means migrate the legacy key once; changes use the transactional shortcut IPC. */
  shortcuts?: ShortcutBindings
  /** Missing = ask once during installation's first launch; settings edits authorize directly. */
  hotkeySetup?: 'accepted' | 'declined' | 'restored'

  openaiApiKey: string
  /** S20: cloud=OpenAI優先、local=端末内のllama.cpp/sayで完結 */
  processingMode: ProcessingMode
  /** 録音操作の登録キー(要 入力監視権限)。⌥Spaceトグルは登録成功時に併用可 */
  pttKey: PttKey
  /** 議事録の保存先フォルダ(空なら初回エクスポート時に選択→記憶) */
  minutesFolder: string
  /** R12: 会議ブリーフ(議題・参加者・用語集)。翻訳文脈・議事録タイトルに使う */
  meetingBrief: MeetingBrief
  /** S22-2: OSへ画面キャプチャ抑制を要求するbest-effort設定。プライバシー境界ではない。 */
  screenShareProtection: boolean
  /**
   * S73-6(v3): 会議の時間帯と議事録を macOS カレンダーへ残す。**既定 ON**(owner 2026-09-23: 紐付けは確認・保存を経て完了するので
   * 既定 ON に損失は無い。うるさければ利用者が外す)。
   */
  calendarSync: boolean
  /** S73-6(v3): 利用者が設定で連携の ON/OFF を自分で選んだか。false の間は保存値が OFF でも既定(ON)として扱う */
  calendarSyncDecided: boolean
  /** S74-2: null=アプリ所有カレンダー。値があれば EventKit calendarIdentifier。 */
  calendarTargetId: string | null
  /** S74-2(v3): アプリが作った専用カレンダーの EventKit calendarIdentifier。 */
  appCalendarId: string | null
  /**
   * S78-1: 自分の予定が入っているカレンダー(EventKit calendarIdentifier の集合)。予定を読む範囲はこれだけ。
   * null = まだ利用者が決めていない。その間は予定を読まず、リンクするときに聞く(S78-4)。
   */
  myCalendarIds: string[] | null
  /** S60-6: show a reminder in the screen corner while meeting capture is active. */
  showMeetingIndicator: boolean
  /**
   * S75-3: 通話(マイク入力と音声出力を同時に使うアプリ)が 10 秒続いたら「会議が始まっていませんか?」と聞く。**既定 ON**
   * (owner 2026-09-28: 誤検知がひどすぎなければよい。うるさければ利用者が外す)。
   */
  meetingCallPrompt: boolean
  /** 初回はtrue。明示的に省略した利用者だけ、次回からBoostを直接切り替える。 */
  confirmBeforeBoost: boolean
  /**
   * S79-1: 会議が終わったら議事録をこの連携(利用者自身の Codex / Claude)で作る。'off' = 端末内。
   * 'off' 以外へ変える patch は同意の操作(S79-2)からだけ送り、main が同意の日時を minutesAgentConsent に残す。
   */
  minutesAgent: MinutesAgentSetting
  /** S79-2: 連携ごとに送ることへ同意した日時。main だけが書く(renderer の patch では受けない) */
  minutesAgentConsent: MinutesAgentConsent
  /** UI copy only. It never changes STT, translation or meeting language selection. */
  uiLanguage: UiLanguagePreference
  /** S3: 表示形式と発話者filterの独立した表示設定。 */
  transcriptDisplay: TranscriptDisplayPreferences
  /** S26-5: 3カラムのレイアウト状態(スプリッタ幅・折りたたみ)。再起動を跨いで復元 */
  uiLayout: UiLayout
}

export const DEFAULT_SETTINGS: UserSettings = {
  openaiApiKey: '',
  processingMode: 'local',
  pttKey: 'fn',
  minutesFolder: '',
  meetingBrief: { agenda: '', participants: '', myRole: '', glossary: [] },
  screenShareProtection: true,
  calendarSync: false,
  calendarSyncDecided: false,
  calendarTargetId: null,
  appCalendarId: null,
  myCalendarIds: null,
  showMeetingIndicator: true,
  meetingCallPrompt: false,
  confirmBeforeBoost: true,
  minutesAgent: 'off',
  minutesAgentConsent: {},
  uiLanguage: 'system',
  transcriptDisplay: DEFAULT_TRANSCRIPT_DISPLAY,
  uiLayout: DEFAULT_UI_LAYOUT
}

/**
 * 永続化するUserSettingsキーの正本。Recordなのでフィールドを足して書き忘れると型検査で落ちる。
 * settings.jsonの読み書きとrendererビューはこの集合へ射影し、旧buildが書いた未知キー
 * (provider平文キーを含む)を持ち回さない。
 */
const USER_SETTINGS_KEY_PRESENCE: Record<keyof UserSettings, true> = {
  shortcuts: true,
  hotkeySetup: true,
  openaiApiKey: true,
  processingMode: true,
  pttKey: true,
  minutesFolder: true,
  meetingBrief: true,
  screenShareProtection: true,
  calendarSync: true,
  calendarSyncDecided: true,
  calendarTargetId: true,
  appCalendarId: true,
  myCalendarIds: true,
  showMeetingIndicator: true,
  meetingCallPrompt: true,
  confirmBeforeBoost: true,
  minutesAgent: true,
  minutesAgentConsent: true,
  uiLanguage: true,
  transcriptDisplay: true,
  uiLayout: true
}

export const USER_SETTINGS_KEYS: ReadonlyArray<keyof UserSettings> =
  Object.keys(USER_SETTINGS_KEY_PRESENCE) as Array<keyof UserSettings>

/** SETTINGS_SETへ渡す差分。含まれたキーだけ更新する(APIキーは空文字で削除) */
export type SettingsPatch = Partial<Omit<UserSettings, 'shortcuts'>>

export type CalendarSourceType = 'local' | 'calDAV' | 'exchange' | 'mobileMe' | 'subscribed' | 'birthdays' | 'other'

export interface WritableCalendar {
  id: string
  title: string
  source: string
  sourceType: CalendarSourceType
  allowsContentModifications: true
}

/**
 * rendererへ返す設定ビュー。APIキーの実値はmainプロセスから出さない
 * (不変条件「APIキーはmainプロセスのみ」)。存在有無だけをフラグで伝える
 */
export type SafeSettings = Omit<UserSettings, 'openaiApiKey'> & {
  hotkeyClaimResult?: HotkeyClaimResult
  hasOpenaiKey: boolean
}

/** 確定発言に結び付いた議事録項目。話者は本文から再推測しない。 */
export interface LiveMinutesItem {
  speaker: string
  text: string
  /** Structured topic heading, optional for saved older snapshots. */
  title?: string
  owner?: string
  deadline?: string
  sources?: Array<{ segmentId: string; speaker: string; startMs: number; text: string }>
}

/** リアルタイム議事録(右パネルに表示、数秒ごとに更新)。S21: 構造化(§6) */
export interface LiveMinutes {
  /** S49-2: このスナップショットを生成した記述粒度。旧データ互換のためoptional */
  detail?: MinutesDetail
  /** いま議論している論点(1行) */
  currentIssue: string
  /** Unavailable summary coverage is status, never a discussion topic. */
  unavailableSourceCount?: number
  generatedAt?: number
  /** currentIssueの根拠segmentにSTT/話者分離段階で付いた話者 */
  currentIssueSpeaker?: string
  /** 会議全体の概要(2行以内)。旧データ互換のためoptional */
  overview?: string
  /** 誰が何を言っているか(話者ごとの要点、新しい順ではなく論点順) */
  points: LiveMinutesItem[]
  /** 決定事項(確定したもののみ) */
  decisions: LiveMinutesItem[]
  /** アクションアイテム。担当者の自由推測はせず、発言者と本文を保持する。 */
  actionItems?: LiveMinutesItem[]
  /** 未解決・保留の論点 */
  openQuestions: LiveMinutesItem[]
}

/** 自動セットアップ(S6 v3)の結果サマリ。必要な仮想デバイスはAI音声注入口の仮想マイクのみ */
export interface SetupSummary {
  /** 仮想マイク(S30-14: NinjaMic 16ch)が存在するか */
  vmic: boolean
  issue?: AppSystemIssue
}

/**
 * 利用者へ常時公開してよい、分類済みのsystem issue。
 * command、absolute path、stack、provider bodyなどのraw errorはこの境界を越えない。
 */
export interface AppSystemIssue {
  code: 'audio-output-setup' | 'audio-output-conflict' | 'audio-output-package-missing'
  messageId:
    | 'audio-output-check-failed'
    | 'audio-output-conflict'
    | 'audio-output-app-outdated'
    | 'audio-output-package-missing'
    | 'audio-output-setup-pending'
    | 'audio-output-setup-failed'
}

/**
 * mainが分類・固定文面化した後だけrendererへ渡す運用通知。
 * raw Error.message、provider response、path、commandはこの境界を越えない。
 */
export interface AppOperationalNotice {
  code: 'meeting' | 'processing' | 'cloud' | 'audio' | 'translation' | 'system'
  severity: 'info' | 'success' | 'warning' | 'error'
  messageId:
    | 'simultaneous-started'
    | 'simultaneous-stopped'
    | 'processing-local'
    | 'processing-boost'
    | 'boost-login-required'
    | 'allowance-exhausted'
    | 'allowance-recovered'
    | 'cloud-unavailable'
    | 'meeting-storage-low'
    | 'meeting-log-create-failed'
    | 'terminal-translation-incomplete'
    | 'meeting-finalization-incomplete'
    | 'meeting-idle-stopped'
    | 'recording-write-failed'
    | 'meeting-log-write-failed'
    | 'recording-off-preparing'
    | 'meeting-audio-repairing'
    | 'meeting-audio-missing'
    | 'meeting-audio-recovered'
    | 'mic-audio-recovered'
    | 'interpretation-route-recovered'
    | 'interpretation-route-failed'
    | 'interpretation-raw-mic'
    | 'interpretation-vmic-unread'
    | 'vmic-lease-busy'
    | 'vmic-driver-outdated'
    | 'audio-input-issue'
    | 'stt-retrying'
    | 'stt-reconnecting'
    | 'stt-preparing'
    | 'stt-recovered'
    | 'minutes-saved'
    | 'meeting-updated'
    | 'translation-checking'
    | 'audio-journal-overflow'
    | 'simultaneous-input-lost'
    | 'simultaneous-connection-lost'
    | 'simultaneous-reconnecting'
    | 'translation-failed-not-sent'
    | 'system-check-failed'
  occurredAt: number
}

/**
 * S6-7(S33-4b): AI音声経路の自己診断の結果。ok=経路正常(届かないなら会議アプリの
 * マイク固定が原因)/ no-signal=準備完了後も受信信号なし / no-device=仮想マイク不在 /
 * unavailable=診断helperを開始できず、経路の正常・異常を判定していない
 */
export type LoopbackResult = 'ok' | 'no-signal' | 'no-device' | 'unavailable'

/** main→renderer のパイプライン状態通知 */
/** S72-1: ノート=sessions/<stamp>/。runs=開始→停止の区間数(再開のたびに+1) */
export interface OpenNote {
  stamp: string
  meetingId: string
  startedAtMs: number
  runs: number
}

export interface AppStatus {
  listening: boolean
  /**
   * S47: 録音(音声WAVの永続保存)の明示オプトイン状態。既定はfalse=文字起こし・議事録のみ。
   * 相手の許可を得てユーザーがオンにしたセッションだけ音声が残る。停止で毎回falseへ戻る
   */
  recordingEnabled?: boolean
  /** Most recently sealed meeting; absent while no meeting has been stopped. */
  lastMeetingOutcome?: MeetingFinalizationOutcome
  /**
   * S72: 開いているノート(停止→再開を跨ぐ会議の単位)。null/absent=次の開始で新規採番。
   * rendererはstampの変化だけをノート境界(発言ログの空化)とみなす(S72-5)
   */
  note?: OpenNote | null
  sttEngine: string // 例: "local whisper.cpp (large-v3-turbo, Metal)"
  sttReady: boolean
  /** OD-4: persistent model lifecycle; renderer derives preparing/recovery UI from this field. */
  translatorReady: boolean // LLM(OpenAI/ローカル)が利用可能か
  /**
   * S61: Local、Boost稼働中、Boost障害中の相互排他状態。
   * Header、アカウント表示、同時通訳入場、実効providerはここから導出する。
   */
  processingState: MeetingProcessingState
  /**
   * AP-103: 同時通訳の開始ゲート(言語ペア・資格情報・利用枠)の**現在の**判定。
   * スイッチの有効表示は processingState と**この値の両方**から導出する。
   * 開始時の判定と同じ関数(resolveTranslationFeatureAvailability)で main が計算し、
   * 言語設定・処理状態・資格情報が変わるたびに公開する。absent = 未計算(有効扱いにしない)
   */
  simultaneousGuard?: import('./translationGuard').TranslationFeatureAvailability
  /**
   * S4-7(AP-128): 逐次通訳の開始ゲートのうち、押す前に分かる理由(言語ペア・処理経路の対応・資格・言語設定の読取)の
   * 現在の判定。押下時と同じ関数で main が計算する。押した後にしか分からない理由(NinjaMic 診断・音声認識の準備・
   * 端末内翻訳の言語データ・利用枠)は押下時に判定し、結果を SpeakState の terminal `not_started` で返す。
   * absent = 未計算(押せる扱い。押下時の判定が正)
   */
  consecutiveGuard?: import('./translationGuard').TranslationFeatureAvailability
  /**
   * 使用中LLMの技術的な表示名(例: "OpenAI" / "ローカル Qwen3-4B (llama.cpp, Metal)")。
   * S29-1: UIの主表示には使わない(診断・E2E判定専用)。ユーザー向け表示はllmLocalから
   * `llmTier()`で導く
   */
  llmEngine?: string
  /**
   * S29-1: **実際に使われている**LLMがローカルか(設定値ではない)。
   * クラウド設定でもAPIキー無効時はローカルへ縮退するため、モード表示は
   * この実測値だけで出す。未検出はundefined
   */
  llmLocal?: boolean
  /** 通訳モード区間の実マイク名(S4-3のマイク解決に使用。既定入力が仮想マイクへ一時切替中)。通常はnull */
  realMicLabel?: string | null
  /** システム既定入力のデバイス名(表示用。S7-7の追従判定はmainのMicSessionControllerが行う) */
  systemMicLabel?: string | null
  /** S33-4a/S25: mainのネイティブ取込がいま実際に使っているマイク名(表示用)。null=取込停止 */
  activeMicLabel?: string | null
  /** S33-4a/S25: 検出済み仮想マイク(AI音声注入口)のCoreAudio名(表示用)。null=未検出 */
  virtualMicLabel?: string | null
  // 旧debugAudioCapture(renderer worklet出力タップ=dbg-tx-aiの有効化)と
  // 旧virtualMicCandidates(rendererのsink解決用候補伝搬)はS33-4bで撤去:
  // 再生・sink解決・デバッグ録音ともmain所有になり、rendererは音声を扱わない
  /**
   * S31-1: 通訳キー(`UserSettings.pttKey`)のグローバル監視が実際に生きているか。
   * 「入力監視」権限がない・ヘルパーのビルドに失敗した場合はfalseで、
   * rendererはキーバッジを実効フォールバック(⌥Space)へ倒す。
   * キー未設定(pttKey='none')でもfalse
   */
  pttFallbackReady?: boolean
  pttReady?: boolean
  /** 詳細画面への入口を持つ分類済みissue。raw Error.messageを格納しない。 */
  systemIssue?: AppSystemIssue
  /** 分類済みの現在通知。systemIssueと独立に表示する。 */
  notice?: AppOperationalNotice
  /** @deprecated renderer入力互換用。mainの送信境界は常にundefinedにする。 */
  message?: string
}

/** 議事録エクスポートの結果 */
export interface MinutesExportResult {
  ok: boolean
  path?: string
  error?: string
  /** S73-8: 詳細議事録をこのノートの予定へ書いたか。off = 連携が OFF(画面で有効化を聞く) */
  calendar?: 'written' | 'off' | 'no_note' | 'failed'
  calendarError?: string
}

/** segment id ×言語に対する訳の逐次更新 */
export interface TranslationUpdate {
  segmentId: string
  lang: Lang
  text: string
  done: boolean
  state?: TranslationState
  outcome?: TranslationTerminalOutcome
  /** relayが供給する論理セッション世代。旧providerとの互換のためoptional。 */
  sessionGeneration?: number
}
