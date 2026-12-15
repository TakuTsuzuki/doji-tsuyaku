export interface MergeableSegment {
  id: string
  speaker: string
  lang: string
  text: string
  startMs: number
  endMs?: number
}

export const MERGE_GAP_MS = 2_000

/**
 * S43-1: 結合セグメントの上限。
 * 上限のない結合は「gap<2秒が続く限り永久成長」する(whisperの強制分割直後は
 * gap=0で必ず連鎖)。結合が大きいほど再翻訳の対象全文が伸び、確定訳の到着が
 * 発話から線形に遅れてリアルタイム性を殺す(2026-08-23実地: 演説で分単位に成長)。
 * 時間上限が主で、文字上限は异常密度入力へのbelt。値の根拠:
 * whisperのsoftSplitMinSec=12/maxUtteranceSec=25の間に置き、1翻訳単位を
 * 「読み切れる1段落」に抑える。変更時はS43-1のテストと訳質への影響を併せて見る。
 */
export const MERGE_MAX_DURATION_MS = 15_000
export const MERGE_MAX_CHARS = 300

/** 既存のwhisper定型出力。空白・周辺記号だけの出力もノイズとして扱う。 */
const WHISPER_NOISE_RE =
  /^[\s([{♪.\-–—ー…、。]*(?:\[?(?:BLANK_AUDIO|MUSIC|inaudible|silence)\]?|ご視聴ありがとうございました。?|Thank you\.?)?[\s)\]}♪.\-–—ー…、。]*$/i

/**
 * S27-12: 同語反復の検出(無音・低品質入力での幻覚の典型形)。
 *
 * 合成例:
 *   `A, A, A, A, A, A, A, A, A product checklist`
 *   `Uh, uh, uh, uh, uh, uh, uh, uh.`
 *
 * **エンジン非依存**の後段防御。正常な発話の反復(「はいはい」「そうそう」)を落とさないため、
 * 判定は「**短い同一トークンが連続してREPEAT_MIN回以上**」に限る。
 * 合成例は既存の境界の回帰確認用。閾値の変更は別途、同意を得た音声で検証する。
 */
const REPEAT_MIN = 4
/** これより長いトークンの反復は、詠唱ではなく意味のある繰り返しとみなす */
const REPEAT_TOKEN_MAX_LEN = 4

export function hasRunawayRepetition(text: string): boolean {
  // 記号・空白で区切る(「I, I, I」「Oh, oh, oh」「はいはいはい」の両形に効くよう
  // CJKは区切りが無いので連続文字列としても見る)
  const tokens = text
    .toLowerCase()
    .split(/[\s,、。.!?！?]+/)
    .filter((t) => t !== '')
  let run = 1
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === tokens[i - 1] && tokens[i].length <= REPEAT_TOKEN_MAX_LEN) {
      run += 1
      if (run >= REPEAT_MIN) return true
    } else {
      run = 1
    }
  }
  return false
}

const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’\-]*/gu
const MARK = /[,、.。!?！？;:；：]/

/**
 * AP-152: 本文に語があるか。合成例 ", , , , , , , , OK, , , ," のように、語の直後でない区切り記号が語より
 * 多い本文は、確信度や文字種にかかわらずどの言語の発話でもない(省略記号は途中で区切った印なので数えない)。
 */
export function hasSpeech(text: string): boolean {
  const skeleton = text.replace(/(?:\.{2,}|…+)/g, '').replace(WORD, 'w').replace(/\s+/g, '')
  const words = skeleton.split('w').length - 1
  let orphans = 0
  for (let index = 0; index < skeleton.length; index++) {
    if (MARK.test(skeleton[index]) && skeleton[index - 1] !== 'w') orphans++
  }
  return words > 0 && orphans <= words
}

/**
 * S1-2/S1-7/S27-12/AP-152: Whisper定型ノイズ・括弧囲みの効果音表記・同語反復の幻覚・語の無い句読点の列を除外する。
 * 文中に括弧を含む通常文は除外しない。
 */
export function isNoiseText(text: string): boolean {
  const trimmed = text.trim()
  if (WHISPER_NOISE_RE.test(trimmed)) return true
  // AP-152: 語の無い句読点の列(`,` は上の正規表現の記号に無い)
  if (!hasSpeech(trimmed)) return true
  if (hasRunawayRepetition(trimmed)) return true
  return (
    /^\*[\s\S]+\*$/.test(trimmed) ||
    /^\[[\s\S]+\]$/.test(trimmed) ||
    /^\([\s\S]+\)$/.test(trimmed) ||
    /^【[\s\S]+】$/.test(trimmed)
  )
}

/**
 * 直前セグメントに結合すべきか(R17): 同一話者・同一言語・時間近接(gapMs以内)。
 * S43-1: 結合後の累積時間・累積文字数が上限を超える結合は行わない(新セグメントとして開始)。
 */
export function shouldMerge(
  prev: MergeableSegment | null,
  next: MergeableSegment,
  gapMs = MERGE_GAP_MS,
  limits = { maxDurationMs: MERGE_MAX_DURATION_MS, maxChars: MERGE_MAX_CHARS }
): boolean {
  if (!prev || prev.speaker !== next.speaker || prev.lang !== next.lang) return false
  const prevEndMs = prev.endMs ?? prev.startMs
  if (next.startMs - prevEndMs > gapMs) return false
  const nextEndMs = next.endMs ?? next.startMs
  if (nextEndMs - prev.startMs > limits.maxDurationMs) return false
  if (prev.text.length + next.text.length > limits.maxChars) return false
  return true
}

/** 同一言語の文を続けて置くときの区切り(日中は無空白、それ以外はスペース)。表示の段落連結(S73-1)と共有 */
export function textJoiner(lang: string): '' | ' ' {
  return lang === 'ja' || lang === 'zh' ? '' : ' '
}

/** 結合後のテキスト(日中は無空白連結、それ以外はスペース連結) */
export function mergeText(prevText: string, nextText: string, lang: string): string {
  const prev = prevText.trim()
  const next = nextText.trim()
  if (!prev) return next
  if (!next) return prev
  return `${prev}${textJoiner(lang)}${next}`
}
