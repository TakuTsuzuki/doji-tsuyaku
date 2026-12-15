/** Restored from engine e8bd17b experimental/cloud-stt; Windows uses this for every supported language. */
import { LicensedWebSocket as WebSocket } from '../../windows/providerAccess'
import { normalizeLang } from '@shared/langs'
import { resample16to24 } from '@shared/pcm'
import type { Lang, ListenLang } from '@shared/types'
import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from './SttProvider'
import { getOpenAiApiKey } from '../../credentials'
import { attachWsHeartbeat } from '../wsHeartbeat'

/**
 * S32-1: OpenAI Realtime transcription(WebSocket)によるクラウドSTT主経路。
 * engineの現行セッション契約を維持してオンライン専用Windows版へ復帰。
 * API接続失敗をローカルモデルへ縮退させない。
 *
 * API契約(公式docs 2026-08-14確認: developers.openai.com/api/docs/guides/realtime-transcription):
 * - 接続: wss://api.openai.com/v1/realtime?intent=transcription(Authorization: Bearer)
 * - 設定: session.update {session:{type:'transcription', audio:{input:{
 *     format:{type:'audio/pcm', rate:24000}, transcription:{model, language?}, turn_detection}}}}
 * - 音声: input_audio_buffer.append {audio: base64 PCM16 24kHz mono}
 * - partial: conversation.item.input_audio_transcription.delta {item_id, delta}
 * - final:   conversation.item.input_audio_transcription.completed {item_id, transcript}
 * - boundary: input_audio_buffer.speech_started/stopped {item_id, audio_start/end_ms}
 * - flush(PTT確定): input_audio_buffer.commit
 * WS・再接続の作法は translate/realtimeSpeech.ts(S8)を踏襲する。
 *
 * S27-1の無音キープアライブは**移植しない**(D5: あれはApple SpeechAnalyzerの解析停止対策。
 * クラウドへゼロPCMを注ぎ続けると無音への課金と幻覚の両方を招く)。
 */

export const ROOM_TRANSCRIPTION_MODEL = 'gpt-live-transcribe'

export interface OpenAiSttOptions {
  url: string
  /** モデルはconfigに集約(既定=低コスト/品質側の切替可能) */
  models: { default: string; quality: string }
  modelChoice: 'default' | 'quality'
  label: string
  /** WSオープン+session.update送信までの許容時間(超過はstart失敗) */
  readyTimeoutMs: number
  /** S52-2: プロトコルping/pongの間隔(0=無効。沈黙WSをonError経路へ合流させる) */
  heartbeatIntervalMs: number
}

/**
 * CORE-4: STT要求のlanguageは必ず明示し、'auto'だけをフィールド省略へマップする。
 * whisperの「省略=en固定」と違い、Realtime transcriptionの省略は多言語自動判定
 * (公式仕様)。省略を書いてよいのはこの関数の中だけ——呼び出し側での省略を禁止する。
 * 言語コードはISO-639-1で、本アプリの言語コード(ja/en/zh)がそのまま通る(R23)。
 */
export function buildTranscriptionSessionUpdate(
  model: string,
  language: ListenLang
): object {
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          transcription: { model, ...(language === 'auto' ? {} : { language }) },
          // Live transcription streams deltas before a client-side commit.
          turn_detection: model === ROOM_TRANSCRIPTION_MODEL ? null : { type: 'server_vad' }
        }
      }
    }
  }
}

/** S32-1: 16kHz PCM16(パイプライン正規形)→24kHz→base64 appendメッセージ */
export function buildAudioAppend(pcm16: Buffer): string {
  const samples = new Int16Array(pcm16.byteLength >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = pcm16.readInt16LE(i * 2)
  const up = resample16to24(samples)
  return JSON.stringify({
    type: 'input_audio_buffer.append',
    audio: Buffer.from(up.buffer, up.byteOffset, up.byteLength).toString('base64')
  })
}

export type OpenAiSttServerEvent =
  | { kind: 'delta'; itemId: string; delta: string }
  | { kind: 'completed'; itemId: string; transcript: string; lang?: string }
  | { kind: 'speechStarted'; itemId: string; audioStartMs: number }
  | { kind: 'speechStopped'; itemId: string; audioEndMs: number }
  | { kind: 'committed'; itemId: string }
  | { kind: 'error'; message: string }

/** サーバイベントのパース。未知タイプ・壊れたJSONはnull(セッションを止めない=S8-3と同作法) */
export function parseOpenAiSttEvent(text: string): OpenAiSttServerEvent | null {
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  switch (obj.type) {
    case 'input_audio_buffer.committed':
      return typeof obj.item_id === 'string'
        ? { kind: 'committed', itemId: obj.item_id }
        : null
    case 'input_audio_buffer.speech_started':
      return typeof obj.item_id === 'string' && typeof obj.audio_start_ms === 'number'
        ? { kind: 'speechStarted', itemId: obj.item_id, audioStartMs: obj.audio_start_ms }
        : null
    case 'input_audio_buffer.speech_stopped':
      return typeof obj.item_id === 'string' && typeof obj.audio_end_ms === 'number'
        ? { kind: 'speechStopped', itemId: obj.item_id, audioEndMs: obj.audio_end_ms }
        : null
    case 'conversation.item.input_audio_transcription.delta':
      return typeof obj.item_id === 'string' && typeof obj.delta === 'string'
        ? { kind: 'delta', itemId: obj.item_id, delta: obj.delta }
        : null
    case 'conversation.item.input_audio_transcription.completed':
      {
        const languages = Array.isArray(obj.languages) ? obj.languages : []
        const firstLanguage = languages
          .map((value) => {
            if (typeof value === 'string') return value
            if (value && typeof value === 'object' && 'code' in value) {
              return typeof (value as { code?: unknown }).code === 'string'
                ? (value as { code: string }).code
                : undefined
            }
            return undefined
          })
          .find((value): value is string => value !== undefined)
      return typeof obj.item_id === 'string' && typeof obj.transcript === 'string'
        ? {
            kind: 'completed',
            itemId: obj.item_id,
            transcript: obj.transcript,
            lang: typeof obj.language === 'string' ? obj.language : firstLanguage
          }
        : null
      }
    case 'error': {
      const err = obj.error as { message?: string } | undefined
      return { kind: 'error', message: err?.message ?? 'openai-stt error' }
    }
    default:
      return null
  }
}

/**
 * S32-1: サーバイベント→SttEventの変換と発話ID採番(純ロジック、テスト対象)。
 * item_idごとに発話を分け、deltaは累積partial、completedはサーバのtranscriptを正とする。
 * start/endはserver VADの音声クロックを正とする。文字deltaの到着時刻を使うと
 * 発話後半のみが話者推定へ渡るため、VADイベント欠落時だけclockMsへ縮退する。
 */
export class OpenAiSttEventMapper {
  private seq = 0
  private readonly autoLanguage: boolean
  private readonly sessionLang: Lang | undefined
  private readonly items = new Map<
    string,
    { utteranceId: string; text: string; startMs: number; endMs?: number }
  >()

  constructor(
    sessionLang: string,
    private readonly clockMs: () => number
  ) {
    this.autoLanguage = sessionLang === 'auto'
    this.sessionLang = normalizeLang(sessionLang)
  }

  map(event: OpenAiSttServerEvent, live = false): SttEvent | null {
    if (event.kind === 'error' || event.kind === 'committed') return null
    if (event.kind === 'speechStarted') {
      const item = this.item(event.itemId)
      item.startMs = event.audioStartMs
      this.items.set(event.itemId, item)
      return null
    }
    if (event.kind === 'speechStopped') {
      const item = this.item(event.itemId)
      item.endMs = event.audioEndMs
      this.items.set(event.itemId, item)
      return null
    }
    const item = this.item(event.itemId)
    if (event.kind === 'delta') {
      item.text += event.delta
      this.items.set(event.itemId, item)
      if (item.text.trim().length === 0) return null
      return {
        utteranceId: item.utteranceId,
        text: item.text,
        isFinal: false,
        lang: this.sessionLang,
        startMs: item.startMs
      }
    }
    // completed: 発話確定。以後同じitem_idは来ない前提でクリーンアップ
    this.items.delete(event.itemId)
    const text = event.transcript.trim()
    if (text.length === 0 && !(live && item.text.trim())) return null
    return {
      utteranceId: item.utteranceId,
      text,
      isFinal: true,
      // セッション言語が具体値ならそれを、autoならサーバの言語判定(あれば)を載せる
      // (S1-6/S1-8の言語ゲートの判定材料。判定値なしは「保持」側に倒れる)
      lang: this.autoLanguage ? normalizeLang(event.lang) : this.sessionLang,
      startMs: item.startMs,
      endMs: item.endMs ?? this.clockMs()
    }
  }

  private item(itemId: string): { utteranceId: string; text: string; startMs: number; endMs?: number } {
    return (
      this.items.get(itemId) ?? {
        utteranceId: `oai-${this.seq++}`,
        text: '',
        startMs: this.clockMs()
      }
    )
  }
}

export class OpenAiRealtimeSttSession implements SttSession {
  private readonly mapper: OpenAiSttEventMapper
  private closed = false
  private open = false
  private readonly preOpen: string[] = []
  /** 送信済み音声時間(ms)。イベント時刻の音声クロック(サンプル数基準) */
  private sentMs = 0
  private readonly live: boolean
  private readonly commits = new Map<string, number>()
  private windowStart = 0
  private quietMs = 0
  private voiced = false
  private audioSinceCommit = false
  private readonly pendingItems = new Set<string>()
  private configured = false
  private terminalUpdatePending = false
  private terminalCommitPending = false
  private terminalEventId = ''
  private terminalSessionUpdate: object = {}
  private checkTerminal(): void {
    if(this.pendingFlush && !this.terminalUpdatePending && !this.terminalCommitPending && !this.commits.size && this.pendingItems.size===0)this.resolvePendingFlush()
  }
  private pendingFlush: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: Error) => void
  } | null = null

  constructor(
    private readonly ws: WebSocket,
    private readonly opts: SttSessionOptions,
    sessionUpdate: object,
    onReady: () => void,
    onReadyError: (err: Error) => void,
    readyTimeoutMs: number,
    heartbeatIntervalMs = 0
  ) {
    this.mapper = new OpenAiSttEventMapper(opts.language, () => this.sentMs)
    const terminal=JSON.parse(JSON.stringify(sessionUpdate))
    this.live = terminal.session.audio.input.turn_detection === null
    terminal.session.audio.input.turn_detection=null
    this.terminalSessionUpdate=terminal
    const timer = setTimeout(
      () => onReadyError(new Error('openai-stt ready timeout')),
      readyTimeoutMs
    )
    ws.on('open', () => {
      ws.send(JSON.stringify(sessionUpdate))
      this.open = true
      for (const msg of this.preOpen.splice(0)) ws.send(msg)
      // S52-2: 「閉じずに沈黙する」WS(half-open TCP・スリープ復帰・AP切替・サーバwedge)は
      // error/closeイベントを出さない。ping/pongで検知しterminateして、既存のonError経路
      // (→listen側のonRemoteSessionErrorリトライ機構)へ合流させる。検知しない場合、
      // 字幕が無言で止まり続け、音声はジャーナルから消費済みで失われる。
      // detachはwsHeartbeat内のcloseリスナーが自動で行う(realtimeSpeech S52-3と同一部品)
      if (heartbeatIntervalMs > 0) {
        attachWsHeartbeat(ws, {
          intervalMs: heartbeatIntervalMs,
          onDead: () => {
            if (!this.closed) {
              this.opts.onError(new Error('openai-stt websocket silent (heartbeat timeout)'))
            }
            try {
              ws.terminate()
            } catch {
              // すでに死んでいる場合はcloseイベント側に任せる
            }
          }
        })
      }
    })
    ws.on('message', (data) => {
      if(this.closed)return
      let raw:Record<string,any>
      try{raw=JSON.parse(String(data))}catch{return}
      if(raw.type==='session.updated'){
        if(!this.configured){this.configured=true;clearTimeout(timer);onReady();return}
        if(this.terminalUpdatePending){
          this.terminalUpdatePending=false;this.terminalCommitPending=true
          this.ws.send(JSON.stringify({type:'input_audio_buffer.commit',event_id:this.terminalEventId}))
        }
        return
      }
      if(raw.type==='conversation.item.input_audio_transcription.failed'){
        this.rejectPendingFlush(new Error('transcription-failed'));this.opts.onError(new Error('transcription-failed'));return
      }
      if (raw.type === 'error' && raw.error?.code === 'input_audio_buffer_commit_empty' && this.commits.delete(raw.error.event_id)) {
        this.checkTerminal()
        return
      }
      if(raw.type==='error' && this.pendingFlush && this.terminalCommitPending && raw.error?.code==='input_audio_buffer_commit_empty' && raw.error?.event_id===this.terminalEventId){
        this.terminalCommitPending=false;this.checkTerminal();return
      }
      const ev = parseOpenAiSttEvent(String(data))
      if (!ev) return
      if (ev.kind === 'error') {
        this.rejectPendingFlush(new Error(ev.message))
        this.opts.onError(new Error(ev.message))
        return
      }
      if (this.live && ev.kind === 'committed') {
        // Commit acknowledgements are ordered. Transcripts may complete in any order.
        const entry = this.commits.entries().next().value
        if (entry) {
          this.commits.delete(entry[0])
          this.mapper.map({ kind: 'speechStarted', itemId: ev.itemId, audioStartMs: entry[1] })
        }
      }
      const mapped = this.mapper.map(ev, this.live)
      if (mapped) this.opts.onEvent(mapped)
      if(ev.kind==='committed'||ev.kind==='speechStarted'||ev.kind==='delta')this.pendingItems.add(ev.itemId)
      if(ev.kind==='committed'&&this.terminalCommitPending)this.terminalCommitPending=false
      if(ev.kind==='completed')this.pendingItems.delete(ev.itemId)
      this.checkTerminal()
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      if (!this.open) onReadyError(err)
      else if (!this.closed) this.opts.onError(err)
    })
    ws.on('close', () => {
      clearTimeout(timer)
      this.rejectPendingFlush(new Error('openai-stt closed before terminal transcription'))
      if (this.closed) return
      const err = new Error('openai-stt websocket closed unexpectedly')
      if (!this.open) onReadyError(err)
      else this.opts.onError(err)
    })
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    // D5: 送るのはセッション中の実キャプチャ音声のみ。ゼロ音声キープアライブは行わない
    const msg = buildAudioAppend(pcm16)
    this.audioSinceCommit = true
    const ms = (pcm16.byteLength >> 1) / (this.opts.sampleRate / 1000)
    this.sentMs += ms
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg)
    else if (!this.open) this.preOpen.push(msg)
    if (!this.live || !this.open || !ms) return

    // Energy only chooses a boundary. Even quiet input is sent, including
    // the frame that crosses the deadline. Keep the socket and mic open.
    let energy = 0
    for (let i = 0; i < pcm16.length; i += 2) energy += pcm16.readInt16LE(i) ** 2
    if (energy > 300 ** 2 * (pcm16.length / 2)) {
      this.voiced = true
      this.quietMs = 0
    } else this.quietMs += ms
    const duration = this.sentMs - this.windowStart
    if (duration >= 20000 || (this.voiced && this.quietMs >= (duration >= 10000 ? 200 : 550))) this.commitLive()
  }

  private commitLive(): void {
    const id = crypto.randomUUID()
    this.commits.set(id, this.windowStart)
    this.windowStart = this.sentMs
    this.audioSinceCommit = this.voiced = false
    this.quietMs = 0
    this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit', event_id: id }))
  }

  /** PTT確定等: 現バッファを即時確定(commitでサーバがfinalを返す) */
  flush(): Promise<void> {
    if (this.pendingFlush) return this.pendingFlush.promise
    if (this.closed || (!this.audioSinceCommit && !this.commits.size && !this.pendingItems.size)) return Promise.resolve()
    if (this.open && this.ws.readyState === WebSocket.OPEN) {
      let resolve!: () => void
      let reject!: (error: Error) => void
      const promise = new Promise<void>((ok, fail) => {
        resolve = ok
        reject = fail
      })
      this.pendingFlush = { promise, resolve, reject }
      if (this.live) {
        if (this.audioSinceCommit) this.commitLive()
        this.checkTerminal()
        return promise
      }
      this.audioSinceCommit = false
      this.terminalEventId=crypto.randomUUID()
      this.terminalUpdatePending=true
      // Disable automatic commits first; the session.updated acknowledgement orders the final manual commit.
      this.ws.send(JSON.stringify(this.terminalSessionUpdate))
      return promise
    }
    return Promise.reject(new Error('openai-stt is not open for terminal commit'))
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.rejectPendingFlush(new Error('openai-stt closed before terminal transcription'))
    this.preOpen.length = 0
    try {
      this.ws.close()
    } catch {
      // already closed
    }
  }

  private resolvePendingFlush(): void {
    const pending = this.pendingFlush
    this.pendingFlush = null
    this.terminalCommitPending=false;this.terminalUpdatePending=false
    pending?.resolve()
  }

  private rejectPendingFlush(error: Error): void {
    const pending = this.pendingFlush
    this.pendingFlush = null
    this.terminalCommitPending=false;this.terminalUpdatePending=false
    pending?.reject(error)
  }
}

export class OpenAiRealtimeStt implements SttProvider {
  readonly name = 'openai-realtime-stt'

  constructor(private readonly opts: OpenAiSttOptions) {}

  async start(sessionOpts: SttSessionOptions): Promise<SttSession> {
    // 不変条件: APIキーはmainプロセスのみ。ログ・エラーメッセージへも出さない
    const apiKey = getOpenAiApiKey()
    if (!apiKey) throw new Error('OpenAI APIキーが未設定です')
    const model = this.opts.models[this.opts.modelChoice]
    const ws = new WebSocket(this.opts.url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'OpenAI-Safety-Identifier': 'jido-tsuyaku-local'
      }
    })
    const sessionUpdate = buildTranscriptionSessionUpdate(model, sessionOpts.language)
    return new Promise<SttSession>((resolve, reject) => {
      let settled = false
      const session = new OpenAiRealtimeSttSession(
        ws,
        sessionOpts,
        sessionUpdate,
        () => {
          if (!settled) {
            settled = true
            resolve(session)
          }
        },
        (err) => {
          if (!settled) {
            settled = true
            try {
              ws.close()
            } catch {
              // already closed
            }
            reject(err)
          }
        },
        this.opts.readyTimeoutMs,
        this.opts.heartbeatIntervalMs
      )
    })
  }
}
