/**
 * PCM音声の共通定数・純関数。
 * パイプラインの正規形は 16kHz mono PCM16、フレームは50ms=1600バイト(不変条件)。
 * 旧実装はRMS×3(スケール不一致)・リサンプル×2・フレーム定数×4箇所に分散していた。
 */

/** パイプラインの正規サンプルレート(Realtime通訳のみ内部で24kHzへ変換) */
export const PCM_SAMPLE_RATE = 16_000
/** OpenAI Realtimeの入出力サンプルレート(プロトコル定数。S35-8のai録音もこのレート) */
export const REALTIME_SAMPLE_RATE = 24_000
/** audio-tap ready行が申告するパイプライン境界形式(CORE-4/T116) */
export const PCM16_16K_MONO_FORMAT = `pcm16-${PCM_SAMPLE_RATE / 1000}k-mono`
/** キャプチャ/タップの1フレーム長 */
export const PCM_FRAME_MS = 50
/** 16kHz mono PCM16 の50msフレーム = 1600バイト */
export const PCM_FRAME_BYTES = (PCM_SAMPLE_RATE / 1000) * PCM_FRAME_MS * 2
/** Realtime audio-feedの1チャンク長(20ms) */
export const REALTIME_CHUNK_FRAMES = 480

/** RMS(int16スケール 0〜32767)。正規化スケール(0〜1)は 32768 で割る */
export function rmsInt16(samples: Int16Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** Node Buffer等のviewから、その範囲だけの新しいArrayBufferを得る(3箇所のas ArrayBufferイディオムの置換) */
export function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
}

/**
 * S7-19(v8): 48kHz取込からの整数比ダウンサンプル。
 * 送信品質の要: 旧「16k取込→24k線形アップサンプル」は帯域8kHz+補間歪みを
 * 翻訳モデルへ食わせていた(EpiAgentとの品質差の主因)。48k統一取込から
 * 情報を落とすだけの変換で 24k(realtime直送)/16k(ローカルSTT)を得る。
 * 隣接平均の簡易ローパス付き(折り返しの主成分を抑制)
 */
export function downsample48to24(input: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor(input.length / 2))
  for (let i = 0; i < out.length; i++) {
    const j = i * 2
    out[i] = (input[j] + (input[j + 1] ?? input[j])) >> 1
  }
  return out
}

export function downsample48to16(input: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor(input.length / 3))
  for (let i = 0; i < out.length; i++) {
    const j = i * 3
    out[i] = Math.round((input[j] + (input[j + 1] ?? input[j]) + (input[j + 2] ?? input[j])) / 3)
  }
  return out
}

/**
 * S7-19(v2): ローカルSTTレーン専用のデジタルゲイン(クランプ付き)。
 * raw取込(EC/NS/AGC全OFF=EpiAgent準拠)では静かなマイクのRMSが適応VADの
 * 絶対下限を割り発話検出が全滅するため、**16k(STT)分岐のみ**を増幅する。
 * 24k(translations API)分岐には適用しない(送信側はEpiAgentと完全一致を維持)
 */
export const STT_LANE_GAIN = 6
export function applyGainInt16(input: Int16Array, gain: number): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const v = input[i] * gain
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v
  }
  return out
}

/** S8-2: 16kHz PCM16 → 24kHz PCM16(線形補間)。Realtime通訳の入力用 */
export function resample16to24(input: Int16Array): Int16Array {
  const outLen = Math.floor((input.length * 3) / 2)
  const out = new Int16Array(outLen)
  const last = input.length - 1
  for (let i = 0; i < outLen; i++) {
    const pos = (i * 2) / 3
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, last)
    const frac = pos - i0
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac)
  }
  return out
}

/** Relay ClientAudio用: 24kHz PCM16を時間長を保って16kHzへ変換する。 */
export function downsample24to16(input: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor((input.length * 2) / 3))
  for (let i = 0; i < out.length; i++) {
    const position = i * 1.5
    const left = Math.floor(position)
    const right = Math.min(left + 1, input.length - 1)
    const fraction = position - left
    out[i] = Math.round(input[left] + (input[right] - input[left]) * fraction)
  }
  return out
}

/**
 * 入出力の時間長を保つ線形補間リサンプル(Float32)。
 * (旧pcm-stream-player workletの自前実装はS33-4bのネイティブ再生移設で撤去済み。
 * 再生系のリサンプルはaudio-play側=AVAudioEngineのコンバータが担う)
 */
export function resampleLinear(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0) {
    throw new RangeError('inputRate must be positive')
  }
  if (!Number.isFinite(outputRate) || outputRate <= 0) {
    throw new RangeError('outputRate must be positive')
  }
  if (input.length === 0) return new Float32Array()
  if (inputRate === outputRate) return input.slice()

  const outputLength = Math.max(1, Math.round((input.length * outputRate) / inputRate))
  const output = new Float32Array(outputLength)
  const sourceStep = inputRate / outputRate
  for (let i = 0; i < outputLength; i++) {
    const position = i * sourceStep
    const left = Math.min(input.length - 1, Math.floor(position))
    const right = Math.min(input.length - 1, left + 1)
    const fraction = position - left
    output[i] = input[left] + (input[right] - input[left]) * fraction
  }
  return output
}
