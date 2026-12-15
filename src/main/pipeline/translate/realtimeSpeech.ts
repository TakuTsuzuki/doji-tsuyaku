/**
 * S8: リアルタイム通訳レーン(gpt-realtime-translate)。
 * 実マイク音声を音声→音声で直接翻訳し、仮想マイクへストリーミングする。
 * WebSocketによるRealtime音声翻訳セッション。
 */

import { LicensedWebSocket as WebSocket } from '../../windows/providerAccess'
import type { Lang } from '@shared/types'
import { resample16to24 } from '@shared/pcm'
import { config } from '../../config'
import { attachWsHeartbeat } from '../wsHeartbeat'

const REALTIME_SEND_CHUNK_SAMPLES = 480 // 20ms @ 24kHz (EpiAgent sendChunkFrames_)

/** S8-1: OpenAIキーがあればrealtime、なければローカル段階パイプライン(whisper→LLM→TTS) */
export function chooseSpeakLane(hasOpenAiKey: boolean): 'realtime' | 'local' {
  return hasOpenAiKey ? 'realtime' : 'local'
}

/** R12: Realtime Translationのセッション設定。文脈なしではinstructions自体を送らない。 */
/**
 * S8-6(v2): translationsエンドポイントへの更新は言語のみ。
 * instructionsは実測(2026-08)で unknown_parameter として拒否され、**更新全体(言語含む)が
 * 無効化**される。さらに音声送信後に更新を再送するとin-flight応答が汚れ、以後の出力音声が
 * 合成無音(ゼロPCM)になる(逐次通訳が毎回無音になった根本原因)。文脈注入はテキスト翻訳
 * レーン(LLM)のみで行う。contextパラメータは互換のため受けるが使用しない
 */
export function buildSessionUpdate(targetLang: Lang, _context?: string): object {
  // S8-15: translationsエンドポイントはvoiceを一切受け付けない(2026-08-08 実APIプローブ:
  // session.voice / session.audio.output.voice / session.output_audio.voice の3形状すべて
  // unknown_parameterで拒否=S8-6v2と同じ「update全体無効化」を誘発する)。
  // 声の固定はsimulエンジン(自前TTS)でのみ可能。ここには絶対にvoiceを足さないこと
  return {
    type: 'session.update',
    session: {
      audio: {
        // S17-4: transcript配信の明示有効化(公式レシピ)。S-T(書き言葉エージェント)の
        // 生命線。未指定だとサーバがtranscriptを送らないセッションがある(実測)
        input: { transcription: { model: 'gpt-realtime-whisper' } },
        output: { language: targetLang }
      }
    }
  }
}

/** S8-2: 16kHz PCM16 → 24kHz PCM16。実装は shared/pcm.ts に一本化(既存importの互換再export) */
export { resample16to24 }

export type RealtimeEvent =
  | { kind: 'audio'; pcm: Buffer } // 24kHz PCM16
  | { kind: 'inputTranscript'; delta: string }
  | { kind: 'outputTranscript'; delta: string }
  | { kind: 'error'; message: string }

/** S8-3: サーバイベントのパース。未知タイプ・壊れたJSONはnull(セッションを止めない) */
export function parseRealtimeEvent(text: string): RealtimeEvent | null {
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  switch (obj.type) {
    case 'session.output_audio.delta':
      return typeof obj.delta === 'string'
        ? { kind: 'audio', pcm: Buffer.from(obj.delta, 'base64') }
        : null
    case 'session.input_transcript.delta':
      return typeof obj.delta === 'string' ? { kind: 'inputTranscript', delta: obj.delta } : null
    case 'session.output_transcript.delta':
      return typeof obj.delta === 'string' ? { kind: 'outputTranscript', delta: obj.delta } : null
    case 'error': {
      const err = obj.error as { message?: string } | undefined
      return { kind: 'error', message: err?.message ?? 'realtime error' }
    }
    default:
      return null
  }
}

export interface RealtimeCallbacks {
  onEvent(ev: RealtimeEvent): void
}

export interface RealtimeTranslateOptions {
  context?: string
}

/** Direct OpenAIとCommercial relayが共有する音声通訳session境界。 */
export interface RealtimeTranslationSession {
  updateContext(context: string): void
  setTargetLang(lang: Lang): void
  sendAudio24(pcm24: ArrayBuffer): void
  /** relayのPTT確定(ClientFlush)。Direct経路は未実装なのでoptional。 */
  flush?(): void
  /** Finish translation input, preserving all output until the server acknowledges closure. */
  finishInput?(): Promise<void>
  close(): void
}

export type RealtimeTranslationFactory = (
  targetLang: Lang,
  callbacks: RealtimeCallbacks,
  options?: RealtimeTranslateOptions
) => RealtimeTranslationSession

/** 通訳モード1回分のWSセッション。入力言語は自動判定、出力言語のみ指定 */
export class RealtimeTranslateSession implements RealtimeTranslationSession {
  private ws: WebSocket
  private open = false
  private closedByClient = false
  private transportTerminalNotified = false
  private queue: string[] = [] // open前に届いたフレームを保持
  /** S7-19(v2): EpiAgent同様、WS送信は20ms(480 samples@24k)単位。端数は次回へ繰り越す */
  private pendingInputPcm = new Int16Array(0)
  private finishFlight: Promise<void> | null = null
  private finishReply: ((error?: Error) => void) | null = null
  private inputFinished = false
  private serverFinished = false

  constructor(
    apiKey: string,
    private targetLang: Lang,
    private cb: RealtimeCallbacks,
    _opts: RealtimeTranslateOptions = {}
  ) {
    const { url, model } = config.speak.realtime
    this.ws = new WebSocket(`${url}?model=${model}`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'OpenAI-Safety-Identifier': 'jido-tsuyaku-local'
      }
    })
    this.ws.on('open', () => {
      if (this.closedByClient || this.transportTerminalNotified) return
      this.sendSessionUpdate()
      this.open = true
      if (process.env.JIDO_E2E === '1') {
        console.log(`[dbg] rt ws open. flushing ${this.queue.length} queued frames`)
      }
      for (const m of this.queue) this.ws.send(m)
      this.queue = []
      // S52-3: 「閉じずに沈黙する」WS(half-open TCP・サーバwedge)はerror/closeイベントを
      // 出さないため、ping/pongで検知してterminateし、既存のtransport終端通知
      // (→live.tsのreconnectAfterError/recordFailure)へ合流させる。検知しない場合、
      // 同時通訳ONのまま相手へ無音が届き続け、誰も気づけない
      attachWsHeartbeat(this.ws, {
        intervalMs: config.speak.realtime.heartbeatIntervalMs,
        onDead: () => {
          this.notifyTransportTerminal('realtime websocket silent (heartbeat timeout)')
          try {
            this.ws.terminate()
          } catch {
            // すでに死んでいる場合はcloseイベント側に任せる
          }
        }
      })
    })
    this.ws.on('message', (data) => {
      if (this.closedByClient || this.transportTerminalNotified) return
      if (process.env.JIDO_E2E === '1') {
        try {
          const raw = JSON.parse(String(data)) as { type?: string; delta?: string }
          if (raw.type === 'session.created' || raw.type === 'session.updated') {
            console.log(`[dbg] rt ${raw.type}: ${String(data).slice(0, 700)}`)
          } else if (raw.type === 'session.output_audio.delta' && raw.delta) {
            const head = Buffer.from(raw.delta, 'base64').subarray(0, 16).toString('hex')
            console.log(`[dbg] rt delta head=${head}`)
          } else if (raw.type !== 'session.input_transcript.delta') {
            console.log(`[dbg] rt event: ${String(data).slice(0, 200)}`)
          }
        } catch {
          // 診断ログ失敗は無視
        }
      }
      try {
        if (JSON.parse(String(data)).type === 'session.closed') {
          this.serverFinished = true
          this.finishReply?.()
          return
        }
      } catch { /* malformed events are ignored by the parser below */ }
      const ev = parseRealtimeEvent(String(data))
      if (!ev) return
      this.cb.onEvent(ev)
    })
    this.ws.on('error', (err) => this.notifyTransportTerminal(err.message))
    this.ws.on('close', (code, reason) => {
      this.open = false
      this.queue = []
      this.pendingInputPcm = new Int16Array(0)
      if (this.closedByClient || this.serverFinished) return
      const suffix = reason.byteLength > 0 ? `: ${reason.toString()}` : ''
      this.notifyTransportTerminal(`realtime websocket closed unexpectedly (${code}${suffix})`)
    })
  }

  /**
   * S8-6(v2): 文脈はこのエンドポイントへ送れない(instructions非対応)ため何もしない。
   * 音声送信後のsession.update再送はin-flight応答を無音化するため決して行わない
   */
  updateContext(_context: string): void {
    // no-op(文脈注入はテキスト翻訳レーンのみ)
  }

  /** S11-3: Listen中の相手言語変更を稼働中セッションの出力言語へ即時反映する */
  setTargetLang(lang: Lang): void {
    if (lang === this.targetLang) return
    this.targetLang = lang
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.sendSessionUpdate()
  }

  private dbgFrameCount = 0

  /**
   * S7-19(v2): 24kHz PCM16フレームを**そのまま**受け、EpiAgentと同じ
   * 480サンプル(20ms)単位へ再チャンク化して送る。端数は次回入力へ繰り越す。
   * 旧「16k入力→線形アップサンプル」は帯域8kHz+補間歪みをモデルへ食わせる品質劣化源
   * だったため全廃。24k化は取込48kからmain入口の整数比ダウンサンプルが行う
   */
  sendAudio24(frame24: ArrayBuffer): void {
    if (this.closedByClient || this.inputFinished || this.transportTerminalNotified) return
    const input = new Int16Array(frame24)
    if (process.env.JIDO_E2E === '1' && this.dbgFrameCount++ % 20 === 0) {
      let peak = 0
      for (const v of input) if (Math.abs(v) > peak) peak = Math.abs(v)
      console.log(
        `[dbg] rt send #${this.dbgFrameCount - 1} peak=${peak} open=${this.open} ws=${this.ws.readyState} queued=${this.queue.length}`
      )
    }

    const combined = new Int16Array(this.pendingInputPcm.length + input.length)
    combined.set(this.pendingInputPcm)
    combined.set(input, this.pendingInputPcm.length)

    let offset = 0
    while (combined.length - offset >= REALTIME_SEND_CHUNK_SAMPLES) {
      const chunk = combined.subarray(offset, offset + REALTIME_SEND_CHUNK_SAMPLES)
      const msg = JSON.stringify({
        type: 'session.input_audio_buffer.append',
        audio: Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('base64')
      })
      if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg)
      else if (!this.open) {
        // Never seal a translation of silently truncated input as a complete utterance.
        if (this.queue.length >= config.speak.realtime.preOpenQueueMaxFrames) {
          this.queue = []
          this.pendingInputPcm = new Int16Array(0)
          this.notifyTransportTerminal('realtime input queue overflow')
          try { this.ws.terminate() } catch { /* transport is already closed */ }
          return
        }
        this.queue.push(msg)
      }
      offset += REALTIME_SEND_CHUNK_SAMPLES
    }
    this.pendingInputPcm = combined.slice(offset)
  }

  finishInput(): Promise<void> {
    if (this.finishFlight) return this.finishFlight
    if (this.closedByClient || this.transportTerminalNotified) return Promise.reject(new Error('translation-session-closed'))
    this.inputFinished = true
    this.finishFlight = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.finishReply?.(new Error('translation-drain-timeout')), config.speak.realtime.completionTimeoutMs)
      this.finishReply = error => {
        clearTimeout(timer)
        this.finishReply = null
        if (error) reject(error)
        else resolve()
      }
      const messages: string[] = []
      if (this.pendingInputPcm.length) messages.push(JSON.stringify({
        type: 'session.input_audio_buffer.append',
        audio: Buffer.from(this.pendingInputPcm.buffer, this.pendingInputPcm.byteOffset, this.pendingInputPcm.byteLength).toString('base64')
      }))
      this.pendingInputPcm = new Int16Array(0)
      messages.push(JSON.stringify({ type: 'session.close' }))
      try {
        if (this.open && this.ws.readyState === WebSocket.OPEN) {
          for (const message of messages) this.ws.send(message)
        } else this.queue.push(...messages)
      } catch (error) { this.finishReply?.(error instanceof Error ? error : new Error('translation-drain-failed')) }
    })
    return this.finishFlight
  }

  close(): void {
    this.closedByClient = true
    this.finishReply?.(new Error('translation-cancelled'))
    this.open = false
    this.queue = []
    this.pendingInputPcm = new Int16Array(0)
    try {
      this.ws.close()
    } catch {
      // already closed
    }
  }

  private sendSessionUpdate(): void {
    this.ws.send(JSON.stringify(buildSessionUpdate(this.targetLang)))
  }

  private notifyTransportTerminal(message: string): void {
    if (this.closedByClient || this.transportTerminalNotified) return
    this.transportTerminalNotified = true
    this.finishReply?.(new Error(message))
    this.cb.onEvent({ kind: 'error', message })
  }
}
