/**
 * IPCチャンネル定義。main/renderer間の通信はここの定数のみを使う(直書き禁止)。
 * R2M = renderer→main (invoke/send), M2R = main→renderer (webContents.send)
 */
export const IPC = {
  // renderer → main
  R2M: {
    WINDOWS_AUDIO_CONNECTION_GET: 'windows:audio-connection-get',
    WINDOWS_AUDIO_CONNECTION_SET: 'windows:audio-connection-set',
    WINDOWS_AUDIO_AUTHORIZE: 'windows:audio-authorize',
    SHORTCUTS_GET: 'shortcuts:get',
    SHORTCUTS_SET: 'shortcuts:set',
    SHORTCUT_CAPTURE_BEGIN: 'shortcuts:capture-begin',
    SHORTCUT_CAPTURE_END: 'shortcuts:capture-end',
    SHORTCUT_LOGIN_SET: 'shortcuts:login-set',
    SPEAK_ASSIST_SHOW: 'speak-assist:show',
    SPEAK_ASSIST_CLOSE: 'speak-assist:close',
    SPEAK_CANCEL: 'speak:cancel',
    MEETING_IDLE_GET: 'meeting:idle-get',
    MEETING_IDLE_RESPOND: 'meeting:idle-respond',
    MEETING_ACTIVITY_GET: 'meeting:activity-get',
    /** S60-6: the background indicator's own stop button (same owner as LISTEN_STOP). */
    MEETING_ACTIVITY_STOP: 'meeting:activity-stop',
    // AUDIO_MIC_FRAME('audio:mic-frame')はS33-4aで撤去: マイク取込はmain所有の
    // ネイティブセッション(audio/micSession.ts)になり、マイクPCMはIPC境界を渡らない
    /** Listenパイプライン開始/停止 */
    LISTEN_START: 'listen:start',
    LISTEN_STOP: 'listen:stop',
    /** Current/upcoming meeting only. It never changes the saved default. */
    MEETING_PROCESSING_MODE_SET: 'meeting:processing-mode-set',
    /** Read-only Boost admission refresh. It may update presentation truth but starts no cloud/billing effect. */
    BOOST_ENTRY_CHECK: 'meeting:boost-entry-check',
    /** S60: caption rail is a view over the same process-owned meeting state. */
    TRANSCRIPT_GET: 'listen:transcript-get',
    CAPTION_TOGGLE: 'caption:toggle',
    CAPTION_SHOW: 'caption:show',
    CAPTION_CLOSE: 'caption:close',
    CAPTION_OPEN_MAIN: 'caption:open-main',
    /** 現在の発言ログ・議事録・翻訳文脈を初期化 */
    THREAD_RESET: 'thread:reset',
    /** S47: 録音(音声の永続保存)のセッション単位オプトイン。payload: boolean */
    RECORDING_SET: 'recording:set',
    /** Speak: ドラフト確定(そのまま/編集後のテキスト)を送出 */
    SPEAK_COMMIT: 'speak:commit',
    /**
     * S31-1: 逐次通訳ボタン(GUI)からのPTT操作。ホットキーと同一の状態機械を叩く。
     * payload: 'tap'(開始/送出/barge-in) | 'hold-start' | 'hold-end'
     */
    SPEAK_PTT: 'speak:ptt',
    /** 同時通訳セッションの開始/停止 */
    SPEAK_LIVE: 'speak:live',
    /** S5-2: 発言ログだけをMarkdownで登録フォルダへ保存(LLM生成なし・即時) */
    TRANSCRIPT_EXPORT: 'transcript:export',
    /** S49: payloadの記述粒度で全リアルタイム議事録を即時再生成(ファイルは書かない) */
    MINUTES_REFRESH: 'minutes:refresh',
    /** 議事録保存先フォルダの選択ダイアログ */
    MINUTES_CHOOSE_FOLDER: 'minutes:choose-folder',
    /** S74-3: 保存済み議事録の確定状態と紐付け候補。 */
    MINUTES_RECORD_GET: 'minutes:record-get',
    /** S74-3: 会議時間と重なる予定候補。 */
    CALENDAR_CANDIDATES: 'calendar:candidates',
    /** S74-3: 既存予定への紐付け / 新規 / 紐付けなしの確定。 */
    MINUTES_CONFIRM: 'minutes:confirm',
    /** S73: カレンダー連携の ON に紐づけて OS のカレンダー許可を求める。戻り: CalendarAccessResult */
    CALENDAR_REQUEST_ACCESS: 'calendar:request-access',
    /** S74-2: 書き込み可能な EventKit カレンダー一覧。 */
    CALENDAR_LIST: 'calendar:list',
    /** S78-4: 「自分のカレンダー」の選択肢と状態。戻り: MyCalendarsView(保存は SETTINGS_SET の myCalendarIds) */
    CALENDAR_MY_CALENDARS: 'calendar:my-calendars',
    /** S73-7: カレンダーに予定が無い直近の会議。戻り: CalendarBackfillCandidate[] */
    CALENDAR_BACKFILL_CANDIDATES: 'calendar:backfill-candidates',
    /** S73-7: 選んだ過去の会議を遡ってカレンダーへ残す。payload: stamp[]、戻り: {written, failed, message?} */
    CALENDAR_BACKFILL: 'calendar:backfill',
    /** S73-8: ノートを直近に保存した詳細議事録で予定へ書く(連携を ON にした直後)。payload: stamp?(省略=開いている会議)、戻り: {calendar, calendarError?} */
    CALENDAR_SYNC_NOTE: 'calendar:sync-note',
    /** S76-1: 詳細議事録 v2 の生成先の選択肢。payload: stamp?(省略=開いている会議)、戻り: {stamp, options} */
    MINUTES_DRAFT_OPTIONS: 'minutes:draft-options',
    /** S76-2: 詳細議事録 v2 を生成して下書きを返す(保存しない)。payload: {stamp?, backend}、戻り: MinutesDraftResult */
    MINUTES_DRAFT_START: 'minutes:draft-start',
    /** S76-2: 生成中の下書きを止める */
    MINUTES_DRAFT_CANCEL: 'minutes:draft-cancel',
    /** S76-3: 校正後の下書きを保存(フォルダ・履歴・カレンダー)。payload: MinutesDraftSaveRequest */
    MINUTES_DRAFT_SAVE: 'minutes:draft-save',
    /** S79-3: 議事録の連携(利用者自身の Codex / Claude CLI)の状態。戻り: MinutesAgentStatus[] */
    MINUTES_AGENT_STATUS: 'minutes:agent-status',
    /** S26: 会議履歴の一覧(userData走査+フォルダ)。戻り: HistoryListData */
    HISTORY_LIST: 'history:list',
    /** S26: 1セッションの閲覧データ取得。payload: stamp、戻り: HistorySessionData | null */
    HISTORY_GET: 'history:get',
    /** S26-6: フォルダ作成。payload: name */
    HISTORY_CREATE_FOLDER: 'history:create-folder',
    /** S26-6: 会議/フォルダの名前変更(inline編集のコミット)。payload: {kind,id,name} */
    HISTORY_RENAME: 'history:rename',
    /** S26-6: ネイティブコンテキストメニュー表示。payload: 対象、戻り: HistoryMenuResult */
    HISTORY_CONTEXT_MENU: 'history:context-menu',
    /** Q16: stamp-only typed batch; paths are resolved in main from current history. */
    HISTORY_BATCH: 'history:batch',
    /** S26-7: ヘッダー「…」オーバーフローメニュー。payload: 現在状態、戻り: HeaderMenuResult */
    HEADER_MENU: 'header:menu',
    /** S26-8⑧: ペインのコンテキストメニュー(3層フォールバック)。戻り: PaneMenuResult */
    PANE_MENU: 'pane:menu',
    // SPEAK_PLAYBACK_DONE('speak:playback-done')/AUDIO_FLOW_REPORT('audio:flow-report')/
    // AUDIO_DEBUG_TX_FRAME('audio:debug-tx-frame')はS33-4bで撤去: 再生とsink選択が
    // main所有のネイティブ再生(audio-play --stream)になり、再生完了はmainが排水を直接検知、
    // 流量カウンタはmain内で完結、worklet出力タップは注入点=dbg-vmicと一致するため不要
    // (AUDIO_DEBUG_VMIC_FRAMEはS33-4aで撤去済み)
    /** S6-7: AI音声経路の自己診断(mainがテストトーン再生+仮想マイク入力で受信検証) */
    SETUP_DIAG: 'setup:diag',
    /** GUI設定の取得/保存 */
    HOTKEYS_INSPECT: 'hotkeys:inspect',
    SETTINGS_GET: 'settings:get',
    SETTINGS_SET: 'settings:set',
    /** Caption surface receives only the display-language preference, not all settings. */
    UI_LANGUAGE_GET: 'settings:ui-language-get',
    /** Language Settings V2 typed surface. */
    LANGUAGE_PREFERENCES_SNAPSHOT_GET: 'language:preferences:snapshot-get',
    LANGUAGE_PREFERENCES_COMMAND: 'language:preferences:command',
    /** Device-local Apple Translation pair status; never changes the fixed language allowlist. */
    LANGUAGE_LOCAL_READINESS: 'language:local-readiness',
    LANGUAGE_LOCAL_PREPARE: 'language:local-prepare',
    /** macOSのプライバシー設定パネルを開く(Fnキー権限用) */
    OPEN_PRIVACY_SETTINGS: 'settings:open-privacy',
    /** 自動セットアップ(同梱ドライバの導入)の実行(S6-1) */
    SETUP_RUN: 'setup:run',
    /**
     * S7-15: 現在状態のpull取得。push(M2R.STATUS)は購読確立前のannounceを取り逃がす
     * レースがあるため、renderer初期化時に必ずpullで同期する
     */
    PRICING_MODEL_PREVIEW: 'app:pricing-model-preview',
    STATUS_GET: 'app:status-get',
    /** T124/R19: 現在のSpeakStateをpullし、再読込後も送出状態を復元する */
    SPEAK_STATE_GET: 'speak:state-get',
    /** T124: 現在のLiveMinutesをpullし、再読込後も議事録表示を復元する */
    LIVE_MINUTES_GET: 'listen:live-minutes-get',
    /** S66-2: re-queue one failed segment×language translation through its original lane. */
    TRANSLATION_RETRY: 'listen:translation-retry',
    /** T103 read-only normalized fixture; main returns data only under the strict E2E parity gate. */
    BILLING_PARITY_FIXTURE: 'billing:parity-fixture',
    /** Personal: fixed offline artifact only; renderer sends kind/version, never href. */
    PERSONAL_BILLING_LEGAL_OPEN: 'personal:billing:legal-open',
    /** S38/T98: Commercial payloads are display-only; no token channel exists. */
    COMMERCIAL_AUTH_GET: 'commercial:auth:get',
    COMMERCIAL_LOGIN: 'commercial:login',
    COMMERCIAL_LOGOUT: 'commercial:logout',
    COMMERCIAL_ACCOUNT_REFRESH: 'commercial:account:refresh',
    COMMERCIAL_QUOTA_GET: 'commercial:quota:get',
    COMMERCIAL_CATALOG_GET: 'commercial:catalog:get',
    COMMERCIAL_CONSENTS_GET: 'commercial:consents:get',
    COMMERCIAL_CONSENTS_ACCEPT: 'commercial:consents:accept',
    COMMERCIAL_ADMISSION_REDEEM: 'commercial:admission:redeem',
    COMMERCIAL_SUPPORT_CREATE: 'commercial:support:create',
    COMMERCIAL_SUPPORT_STATUS: 'commercial:support:status',
    COMMERCIAL_ACCOUNT_EXPORT: 'commercial:account:export',
    COMMERCIAL_ACCOUNT_DELETE: 'commercial:account:delete',
    COMMERCIAL_ACCOUNT_DELETE_CANCEL: 'commercial:account:delete-cancel',
    /** S38-4/T103: opaque purchase projection; URL/key/token stay in main. */
    COMMERCIAL_BILLING_PORTAL: 'commercial:billing:portal',
    COMMERCIAL_BILLING_SOURCE: 'commercial:billing:source',
    COMMERCIAL_BILLING_CATALOG: 'commercial:billing:catalog',
    COMMERCIAL_BILLING_CONFIRM: 'commercial:billing:confirm',
    COMMERCIAL_BILLING_STATUS: 'commercial:billing:status',
    COMMERCIAL_BILLING_RECHECK: 'commercial:billing:recheck',
    COMMERCIAL_BILLING_REOPEN: 'commercial:billing:reopen',
    COMMERCIAL_BILLING_LEGAL_OPEN: 'commercial:billing:legal-open'
  },
  // main → renderer
  M2R: {
    WINDOWS_AUDIO_CONNECTION: 'windows:audio-connection',
    SHORTCUTS_CHANGED: 'shortcuts:changed',
    SHORTCUT_CAPTURE: 'shortcuts:capture',
    MEETING_IDLE_STATE: 'meeting:idle-state',
    /** S60-6: payload MeetingActivityState (wall-clock start of the running meeting). */
    MEETING_ACTIVITY_STATE: 'meeting:activity-state',
    HOTKEYS_CHANGED: 'hotkeys:changed',
    /** TranscriptSegment(partial/final両方) */
    TRANSCRIPT: 'listen:transcript',
    /** 表示済みsegmentの削除。payload: { id: string } */
    TRANSCRIPT_REMOVE: 'listen:transcript-remove',
    /** segment idに対する訳の追記/差し替え */
    TRANSLATION: 'listen:translation',
    /** LiveMinutes(リアルタイム議事録の更新) */
    LIVE_MINUTES: 'listen:live-minutes',
    /** SpeakState遷移(PTTホットキーはmainが検出するため) */
    SPEAK_STATE: 'speak:state',
    /** パイプライン状態(STTエンジン・翻訳可否など) */
    STATUS: 'app:status',
    /** Keeps every app-owned surface in the same chrome language. */
    UI_LANGUAGE_CHANGED: 'settings:ui-language-changed',
    LANGUAGE_PREFERENCES_SNAPSHOT: 'language:preferences:snapshot',
    /** S39: relayのquota/purchase/usage表示更新(allowlisted DTOのみ)。 */
    COMMERCIAL_RELAY_EVENT: 'commercial:relay:event',
    /** S31-4: 履歴の内容が変わった(自動命名・議事録の遅延保存)。rendererは一覧を再取得する */
    HISTORY_CHANGED: 'history:changed',
    /** S74-4: custom protocol / loopback が解決した履歴 stamp を開く */
    NOTE_OPEN: 'note:open',
    /** S76-2: 詳細議事録 v2 の生成の進捗。payload: MinutesDraftProgress */
    MINUTES_DRAFT_PROGRESS: 'minutes:draft-progress',
    // TTS_AUDIO('speak:tts-audio')/SPEAK_AUDIO_CHUNK('speak:audio-chunk')/
    // SPEAK_AUDIO_DONE('speak:audio-done')はS33-4bで撤去: 再生はmain所有の
    // ネイティブヘルパー(audio-play --stream)になり、音声PCMはIPC境界を渡らない(S33-1)
    /** S15-2/R22-3: 文マーカー(再生位置ハイライト)。payload: SpeakMarker */
    SPEAK_AUDIO_MARKER: 'speak:audio-marker',
    /**
     * S33-4b/S15-2/S18-1: ネイティブ再生の再生位置イベント(表示専用)。
     * payload: SpeakPlaybackPosition(playedBytes/playing/routed/generation)
     */
    SPEAK_PLAYBACK_POSITION: 'speak:playback-position'
  }
} as const
