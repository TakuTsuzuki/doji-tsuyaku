import type { ListenLang } from '@shared/types'

export interface SttEvent {
  /** 同一発話のpartial/finalを対応付けるID(provider内で採番) */
  utteranceId: string
  text: string
  isFinal: boolean
  /** STTが検出した言語(自動判定時)。未対応言語はListen側の言語ゲートで除外する */
  lang?: string
  speaker?: string
  startMs: number
  endMs?: number
  /** relay等が供給する論理セッション世代。ローカルproviderではListenが補う。 */
  sessionGeneration?: number
}

/**
 * Provider固有の挙動を名前判定せずconsumerへ伝える契約。
 * 未宣言providerは従来挙動(volatileを速報翻訳へ使用)として扱う。
 */
export interface SttSessionCapabilities {
  supportsAutoLanguage: boolean
  ownsEndpointing: boolean
  emitsVolatile: boolean
  emitsAudioRange: boolean
  requiresInstalledAsset: boolean
  /** raw volatileを翻訳へ渡すか。Appleはfinalが速いためfinal-only。 */
  volatileTranslation: 'raw' | 'final-only'
  /** trueなら話者推定待ちよりfinal表示latencyを優先する。 */
  lowLatencyFinals: boolean
}

export interface SttSessionOptions {
  language: ListenLang
  /**
   * S62-5: 同じ音声を並走認識する相手側の言語。providerが扱えないときは無視してよい。
   * Appleは設定言語を優先し、聞き取れない区間だけこの言語の結果へ置き換える。
   */
  secondaryLanguage?: ListenLang
  /**
   * S62-5: 並走言語の速報をすぐ表示するか。相手レーンだけが使う(自分レーンは音響エコーの
   * 判定が確定文にしか効かないため、相手の声の回り込みを自分の速報として出さない)。
   */
  showSecondaryDrafts?: boolean
  sampleRate: number // PCM16 mono
  /**
   * S1-9: 推論を実行するwhisper-serverプロセスの選択。
   * 'remote'=相手ch専用(他レーンにブロックされない) / 'my'=自分ch+Speak共用。
   * 省略時は'remote'。
   */
  channel?: 'remote' | 'my'
  onEvent: (e: SttEvent) => void
  onError: (err: Error) => void
}

export interface SttSession {
  /** relay等、同じsessionが正規化済み翻訳更新も供給する場合。 */
  readonly providesTranslations?: boolean
  readonly capabilities?: Readonly<SttSessionCapabilities>
  sendAudio(pcm16: Buffer): void
  /** 現在の発話バッファを即時確定させfinalイベントを発火する(PTT停止時などに使用) */
  flush?(): void | Promise<void>
  close(): Promise<void>
}

/** ストリーミングSTTの共通インターフェース(Apple/Whisper/OpenAI/relay。DiarizingSttがラップする) */
export interface SttProvider {
  readonly name: string
  start(opts: SttSessionOptions): Promise<SttSession>
}
