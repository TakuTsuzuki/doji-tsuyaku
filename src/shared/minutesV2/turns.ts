import type { TranscriptSegment } from '../types'

/**
 * 詳細議事録 v2 の入力単位(MINUTES-REBUILD §3.1)。確定 segment を時刻順に並べ、
 * 相槌だけの発話を除き、同じ話者の連続発話を 1 ターンに連結する。
 */
export interface MinutesTurn {
  /** T1, T2, … 時系列順 */
  id: string
  /** 内部の話者 ID(me / S? / S1 …)。LLM へは渡さない。表示は名簿(roster.ts)が決める */
  speaker: string
  startMs: number
  endMs: number
  text: string
  segmentIds: string[]
}

const BACKCHANNEL = /^(?:うん|うーん|ううん|うんうん|えー|ええ|あの|あのー|えっと|えーと|はい|はいはい|なるほど|そうですね|そうですか|そうそう|そうだね|そうね|まあ|ああ|あー|あ|ん|へえ|ほう|おお|嗯|哦|啊|唔|uh|um|hmm|hm|mhm|mm|yeah|yes|okay|ok|right|aha|isee)+$/u

/** 内容の無い相槌だけの発話か。実質的な文に含まれる相槌は落とさない */
export function isBackchannel(text: string): boolean {
  const compact = text.normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\p{Z}\s]/gu, '')
  return compact === '' || BACKCHANNEL.test(compact)
}

/** 1 ターンの上限。これを超える独話は次のターンへ分ける(窓の大きさを有界にする) */
export const MAX_TURN_CHARS = 1_200

export function buildTurns(segments: readonly TranscriptSegment[]): MinutesTurn[] {
  const ordered = segments
    .filter((segment) => segment.isFinal && segment.text.trim())
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
  const turns: MinutesTurn[] = []
  for (const segment of ordered) {
    const text = segment.text.trim()
    if (isBackchannel(text)) continue
    const endMs = segment.endMs ?? segment.startMs
    const previous = turns.at(-1)
    if (previous && previous.speaker === segment.speaker &&
      Array.from(previous.text).length + Array.from(text).length <= MAX_TURN_CHARS) {
      previous.text = joinText(previous.text, text)
      previous.endMs = Math.max(previous.endMs, endMs)
      previous.segmentIds.push(segment.id)
      continue
    }
    turns.push({ id: '', speaker: segment.speaker, startMs: segment.startMs, endMs, text, segmentIds: [segment.id] })
  }
  turns.forEach((turn, index) => { turn.id = `T${index + 1}` })
  return turns
}

function joinText(left: string, right: string): string {
  // 日本語・中国語は区切りの空白を入れない。欧文はスペースで繋ぐ
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、]$/u.test(left)
  return cjk ? `${left}${right}` : `${left} ${right}`
}

/** mm:ss(会議開始からの経過)。文字起こし全文の表記と同じ */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
