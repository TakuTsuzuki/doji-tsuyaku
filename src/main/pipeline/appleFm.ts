import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type OpenAI from 'openai'
import { contentFreeDebugErrorClass } from '../debugPrivacy'
import { swiftHelperNeedsBuild } from '../swiftHelper'

/**
 * S30-1: Apple Foundation Models(Apple Intelligence)によるオンデバイスLLM。
 * 実体は scripts/llm-apple.swift(→vendor/bin/llm-apple)の常駐子プロセス。
 *
 * 既存の全LLM消費者(議事録・逐次整形・simul翻訳・プロファイル蒸留)は
 * `Llm.client`のOpenAI SDK形状(chat.completions.create)だけに依存しているため、
 * その最小面を実装したアダプタを差し込むことで消費者側は無改修で済む。
 */

export interface AppleFmOptions {
  helperSrc: string
  helperBin: string
  label: string
  /**
   * S30-15: レーン名(live-minutes / minutes / distill …)。
   * **レーンごとに別のllm-appleプロセス**を持たせ、重い生成が他レーンを待たせない
   * (S30-9のレーン別プロセス原則をFMにも適用)。診断表示にも使う
   */
  lane?: string
  /**
   * S30-15: 無操作がこの時間続いたらレーンのプロセスを終了する。
   * レーンを増やすと常駐プロセスも増えるため、使われていないレーンは畳んで
   * 「会議中ずっとオンデバイスLLMが居座る」状態を作らない
   */
  idleShutdownMs: number
  /** オンデバイスFMのコンテキスト上限(約4Kトークン)。超過要求は明示失敗する */
  maxPromptChars: number
  /**
   * S30-10: 呼び出し側が上限を指定しなかった場合の出力トークン上限。
   * 無制限だとFMが延々と要約・敷衍を続け(実測: 議事録1回で19秒・3392文字)、
   * 同じFMを使う他の処理を長時間ブロックする
   */
  defaultMaxTokens: number
  /** deltaが途絶したらエラー化する無応答タイムアウト(生成中はdeltaが継続的に届く) */
  inactivityTimeoutMs: number
  temperature: number
  /** テストから注入可能。productionはElectronのapp.isPackagedで判定する。 */
  isPackaged?: boolean
}

/** 消費者が実際に使っているOpenAI chat.completions.createの入力面 */
/** Native guided-generation schemas in llm-apple.swift (MINUTES-REBUILD §3.3 adds the v2 set). */
export type FmStructuredOutput =
  | 'minutes-v1' | 'minutes-edit-v1' | 'minutes-check-v1'
  | 'minutes-window-v2' | 'minutes-same-topic-v2' | 'minutes-topic-v2' | 'minutes-action-check-v2'

export interface FmChatParams {
  model: string
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  stream?: boolean
  max_tokens?: number
  max_completion_tokens?: number
  response_format?: { type: 'json_object' }
  temperature?: number
  /** Private native adapter format; never sent to a cloud provider. */
  structuredOutput?: FmStructuredOutput
}

export interface FmRequest {
  system: string
  prompt: string
  maxTokens?: number
  temperature: number
  structuredOutput?: FmStructuredOutput
}

/**
 * S30-1: OpenAI形状メッセージ→FMヘルパー要求への純変換。
 * systemは統合してinstructionsへ、それ以外は結合してpromptへ。
 * コンテキスト超過を黙って切り詰めると、呼び出し側がcoverage成功と誤認する。
 * 各consumerが意味単位で分割できるよう、ここでは生成前に明示失敗する。
 */
export function buildFmRequest(params: FmChatParams, opts: AppleFmOptions): FmRequest {
  if (params.stream && params.structuredOutput) {
    throw new Error('structured minutes require a complete non-streaming response')
  }
  const system = params.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const prompt = params.messages
    .filter((m) => m.role !== 'system')
    .map((m) => m.content)
    .join('\n\n')
  if (prompt.length > opts.maxPromptChars) {
    throw new Error(`apple-fm prompt exceeds limit (${prompt.length} > ${opts.maxPromptChars})`)
  }
  const maxTokens = params.max_tokens ?? params.max_completion_tokens ?? opts.defaultMaxTokens
  return {
    system,
    prompt,
    maxTokens,
    ...(params.structuredOutput ? { structuredOutput: params.structuredOutput } : {}),
    temperature: params.temperature ?? opts.temperature
  }
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleFmOptions): Promise<void> {
  if (!swiftHelperNeedsBuild({
    helperBin: opts.helperBin,
    helperSrc: opts.helperSrc,
    label: 'llm-apple',
    isPackaged: opts.isPackaged
  })) return
  buildPromise ??= new Promise<void>((resolve, reject) => {
    mkdirSync(dirname(opts.helperBin), { recursive: true })
    execFile('swiftc', ['-O', opts.helperSrc, '-o', opts.helperBin], (err) =>
      err ? reject(err) : resolve()
    )
  }).finally(() => {
    buildPromise = null
  })
  return buildPromise
}

export interface FmProbeResult {
  available: boolean
  reason?: string
}

let probeCache: FmProbeResult | null = null

/** Apple Intelligence可用性の照会(プロセス内キャッシュ)。不調はunavailable扱い */
export async function probeAppleFm(opts: AppleFmOptions, force = false): Promise<FmProbeResult> {
  if (probeCache && !force) return probeCache
  try {
    await ensureHelper(opts)
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.helperBin, ['probe'], { timeout: 30_000 }, (err, out) =>
        err ? reject(err) : resolve(out)
      )
    })
    probeCache = JSON.parse(stdout.trim()) as FmProbeResult
  } catch (err) {
    probeCache = { available: false, reason: (err as Error).message.slice(0, 120) }
  }
  return probeCache
}

type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>

interface Pending {
  onDelta: (text: string) => void
  onDone: () => void
  onError: (err: Error) => void
}

interface HelperEvent {
  type?: string
  id?: number
  delta?: string
  done?: boolean
  error?: string
}

/**
 * llm-appleヘルパーのクライアント。OpenAI SDKの使用面(chat.completions.create)を
 * 実装し、`asOpenAi()`でLlm.clientへ差し込む。ストリーミングはヘルパーのdelta行を
 * OpenAI chunk形状へ変換する。
 */
export class AppleFmClient {
  private child: HelperProcess | null = null
  private readyPromise: Promise<HelperProcess> | null = null
  private finishReady: ((error?: Error) => void) | null = null
  private generation = 0
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  /** レーン名(診断・テスト用) */
  get lane(): string {
    return this.opts.lane ?? 'default'
  }

  /** テスト・診断用: レーンのヘルパープロセスが生きているか */
  isRunning(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null
  }

  readonly chat = {
    completions: {
      create: (params: FmChatParams, options?: { signal?: AbortSignal }): Promise<unknown> => this.create(params, options?.signal)
    }
  }

  constructor(private readonly opts: AppleFmOptions) {}

  /** Llm.client(OpenAI SDK型)への唯一のキャスト点。使用面はcreateのみ(上記参照) */
  asOpenAi(): OpenAI {
    return this as unknown as OpenAI
  }

  /** 実行中の要求が無くなったらレーンのプロセスを畳む(S30-15) */
  private armIdleShutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.pending.size > 0 || !this.child) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.pending.size === 0) this.dispose()
    }, this.opts.idleShutdownMs)
    this.idleTimer.unref?.()
  }

  private cancelIdleShutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private ensureChild(): Promise<HelperProcess> {
    this.cancelIdleShutdown()
    if (this.readyPromise) return this.readyPromise
    const generation = this.generation
    // Reserve startup before the first await: concurrent callers must share it.
    this.readyPromise = new Promise<HelperProcess>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      this.finishReady = error => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(this.child!)
      }
      const fail = (error: Error): void => {
        if (this.generation === generation) this.retire(error)
      }
      void ensureHelper(this.opts).then(() => {
        if (this.generation !== generation) return
        const child = spawn(this.opts.helperBin, ['serve'], {
          stdio: ['pipe', 'pipe', 'pipe']
        }) as HelperProcess
        this.child = child
        let rest = ''
        timer = setTimeout(() => fail(new Error('llm-apple ready timeout')), 30_000)
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          if (this.child !== child) return
          rest += chunk
          const lines = rest.split('\n')
          rest = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) continue
            let parsed: HelperEvent
            try {
              parsed = JSON.parse(trimmed)
            } catch {
              continue
            }
            if (parsed.type === 'ready') {
              this.finishReady?.()
              this.finishReady = null
              this.armIdleShutdown()
              continue
            }
            if (typeof parsed.id !== 'number') continue
            const entry = this.pending.get(parsed.id)
            if (!entry) continue
            if (parsed.error !== undefined) {
              this.pending.delete(parsed.id)
              entry.onError(new Error(parsed.error))
            } else if (parsed.done) {
              this.pending.delete(parsed.id)
              entry.onDone()
            } else if (parsed.delta !== undefined) {
              entry.onDelta(parsed.delta)
            }
          }
        })
        child.stderr.resume()
        child.stdin.on('error', fail)
        child.on('exit', () => fail(new Error('llm-apple exited')))
        child.on('error', fail)
      }).catch(fail)
    })
    return this.readyPromise
  }

  /** Cancel one caller's startup wait without cancelling other callers on this lane. */
  private async ready(signal?: AbortSignal): Promise<HelperProcess> {
    const ready = this.ensureChild()
    if (!signal) return ready
    let abort!: () => void
    try {
      return await Promise.race([ready, new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  private async create(params: FmChatParams, signal?: AbortSignal): Promise<unknown> {
    if (params.stream) return this.createStream(params, signal)
    let content = ''
    for await (const delta of this.request(buildFmRequest(params, this.opts), signal)) content += delta
    return { choices: [{ message: { content } }] }
  }

  /** OpenAIストリーミング互換: chunk.choices[0].delta.content を逐次yield */
  private async createStream(params: FmChatParams, signal?: AbortSignal): Promise<AsyncIterable<unknown>> {
    const source = this.request(buildFmRequest(params, this.opts), signal)
    async function* chunks(): AsyncGenerator<unknown> {
      for await (const delta of source) {
        yield { choices: [{ delta: { content: delta } }] }
      }
    }
    return chunks()
  }

  /** 1要求のdeltaストリーム。イテレーション中断(barge-in等)はヘルパーへcancelを送る */
  private async *request(req: FmRequest, signal?: AbortSignal): AsyncGenerator<string> {
    signal?.throwIfAborted()
    const child = await this.ready(signal)
    signal?.throwIfAborted()
    if (this.child !== child) throw new Error('llm-apple exited')
    this.cancelIdleShutdown()
    const id = this.nextId++
    const queue: string[] = []
    let done = false
    let error: Error | null = null
    let wake: (() => void) | null = null
    const notify = (): void => {
      wake?.()
      wake = null
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const resetTimer = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        error = new Error('llm-apple inactivity timeout')
        this.pending.delete(id)
        if (this.child === child) child.stdin.write(JSON.stringify({ id, cancel: true }) + '\n')
        notify()
      // Guided generation reports complete partial fields less frequently than
      // text deltas, especially while the on-device model is busy with other on-device work.
      }, this.opts.inactivityTimeoutMs * (req.structuredOutput ? 3 : 1))
    }
    this.pending.set(id, {
      onDelta: (text) => {
        queue.push(text)
        resetTimer()
        notify()
      },
      onDone: () => {
        done = true
        notify()
      },
      onError: (err) => {
        error = err
        // S20-17(c): FMの失敗はプロンプト依存(unsupportedLanguageOrLocale等)のため現物を残す
        if (process.env.JIDO_E2E === '1') {
          console.log(
            `[dbg] apple-fm error: ${err.message} systemLen=${req.system.length} promptLen=${req.prompt.length}\n` +
              `[dbg] apple-fm system<<<${req.system}>>>\n[dbg] apple-fm prompt<<<${req.prompt}>>>`
          )
        } else if (process.env.JIDO_DEBUG === '1') {
          console.log(
            `[dbg] apple-fm error class=${contentFreeDebugErrorClass(err)} ` +
              `systemChars=${[...req.system].length} promptChars=${[...req.prompt].length}`
          )
        }
        notify()
      }
    })
    const abort = (): void => {
      error = new Error('llm-apple aborted')
      this.pending.delete(id)
      if (this.child === child) child.stdin.write(JSON.stringify({ id, cancel: true }) + '\n')
      notify()
    }
    signal?.addEventListener('abort', abort, { once: true })
    resetTimer()
    child.stdin.write(
      JSON.stringify({
        id,
        system: req.system,
        prompt: req.prompt,
        ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
        temperature: req.temperature,
        ...(req.structuredOutput ? { structuredOutput: req.structuredOutput } : {})
      }) + '\n'
    )
    try {
      for (;;) {
        while (queue.length > 0) yield queue.shift() as string
        if (error) throw error
        if (done) return
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      if (timer) clearTimeout(timer)
      if (!done && !error) {
        // 消費者が途中でイテレーションを打ち切った(barge-in等)。生成を止める
        this.pending.delete(id)
        if (this.child === child) child.stdin.write(JSON.stringify({ id, cancel: true }) + '\n')
      }
      this.armIdleShutdown()
    }
  }

  private retire(error: Error): void {
    this.cancelIdleShutdown()
    this.generation++
    const child = this.child
    this.child = null
    this.readyPromise = null
    this.finishReady?.(error)
    this.finishReady = null
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) entry.onError(error)
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
  }

  dispose(): void {
    this.retire(new Error('llm-apple disposed'))
  }
}

/**
 * S30-15: レーン別クライアントの登録簿。
 * 同じレーンは使い回し、違うレーンは**必ず別プロセス**になることをここで保証する
 * (呼び出し側が新しい用途を足すとき、既存レーンへ相乗りできないようにするのが目的)。
 */
const laneClients = new Map<string, AppleFmClient>()

export function getAppleFmClient(lane: string, opts: AppleFmOptions): AppleFmClient {
  const existing = laneClients.get(lane)
  if (existing) return existing
  const client = new AppleFmClient({ ...opts, lane })
  laneClients.set(lane, client)
  return client
}

/** アプリ終了・テスト用: 全レーンのプロセスを畳む */
export function disposeAppleFmClients(): void {
  for (const client of laneClients.values()) client.dispose()
  laneClients.clear()
}
