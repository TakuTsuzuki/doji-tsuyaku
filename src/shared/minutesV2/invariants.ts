import { canonicalMinutesText, minutesTextsEquivalent } from '../liveMinutes'
import { rosterName, type SpeakerRoster } from './roster'
import { UNKNOWN_SPEAKER_TOKEN } from '../speakerLabel'
import type { ComposedMinutes, MinutesInvariantReport } from './types'
import type { MinutesTurn } from './turns'

/**
 * 描画直前の不変条件(MINUTES-REBUILD §3.4)。生成器が何を返しても、顧客へ出る議事録で
 * 内部 ID・システム文言・丸写しの見出し・重複文・状態文の Next Action が出ないようにする。
 */

export const MAX_HEADING_CHARS = 40

/** 期限として受け付ける言い回し(日時・期間・次回)。原文に無いものは別途落とす */
const DEADLINE = /(?:\d|今日|明日|明後日|今週|来週|再来週|今月|来月|月末|週末|年度|年内|年明け|次回|までに|中に|以内|曜|午前|午後|後日|早め|すぐ)/u

/** 本文へ出てはいけないシステム文言(旧実装の縮退表示を含む) */
const SYSTEM_TEXTS = [
  /要約できませんでした/u,
  /最終整理は一部未完了/u,
  /LLM未設定/u,
  /議事録の自動生成に失敗/u,
  /未要約の発言/u,
  /could not be summari[sz]ed/iu,
  /Final editing is incomplete/iu
]

/**
 * 内部の話者 ID。`S?`(表記ゆれは UNKNOWN_SPEAKER_TOKEN と同じ)・`S1`(全角 `Ｓ１` を含む)と、
 * 日本語の助詞・コロンが続く `me`
 */
const INTERNAL_ID = new RegExp(
  // ID の後の空白は語の区切り。日本語が続くなら詰める(「S? が」→「相手が」。v1 の出口と同じ)
  `(^|[^A-Za-z0-9Ａ-Ｚａ-ｚ０-９])(${UNKNOWN_SPEAKER_TOKEN.source}|[SＳ][0-9０-９]{1,2}(?![0-9０-９A-Za-z]))` +
    '(?:[ \\t　]+(?=[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}、。]))?' +
    '|(^|[\\s（(「。、])(me)(?=\\s*[:：]|[はがのをにも])',
  'gu'
)

export function countInternalSpeakerIds(text: string): number {
  return [...text.matchAll(INTERNAL_ID)].length
}

/** HTML コメント(`<!-- sources: me:g1:… -->` の根拠 ID)は書き換えない */
export function replaceInternalSpeakerIds(text: string, roster: SpeakerRoster): string {
  return text.split(/(<!--[\s\S]*?-->)/u).map((part) => part.startsWith('<!--') ? part : replaceInProse(part, roster)).join('')
}

function replaceInProse(text: string, roster: SpeakerRoster): string {
  return text.replace(INTERNAL_ID, (_match, lead1: string | undefined, id1: string | undefined, lead2: string | undefined, id2: string | undefined) => {
    const lead = lead1 ?? lead2 ?? ''
    const id = (id1 ?? id2 ?? '').normalize('NFKC').replace(/\s+/gu, '')
    return `${lead}${rosterName(roster, id)}`
  })
}

export function containsSystemText(text: string): boolean {
  return SYSTEM_TEXTS.some((pattern) => pattern.test(text))
}

/** 文へ分ける(日本語の句点・欧文のピリオド・改行)。短い断片も残す */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。．！？!?])|(?<=\.)\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

/** 重複判定に使える長さの文だけ(短い相槌的断片は重複と数えない) */
export function sentences(text: string): string[] {
  return splitSentences(text).filter((sentence) => canonicalMinutesText(sentence).length >= 6)
}

/**
 * Next Action にしてはいけない文: 会議中の状態・現在進行(「画面共有してますね」「検討しています」)。
 * 将来の作業を示す語(〜する・〜します・〜予定・までに・お願い)が無いものだけを落とす。
 */
export function isStateNotTask(task: string): boolean {
  const text = task.trim()
  const future = /(?:します|する|しておく|しておきます|予定|までに|お願い|依頼|連絡|送る|送付|共有する|確認する|相談する|検討する|返信|提出|作成|準備|進める|手続き|プレゼン|声をかけ|調整)/u
  if (/(?:して|て)(?:い)?ます(?:ね|よ)?[。．.]?$/u.test(text) && !/(?:しておきます|ておきます)$/u.test(text)) return true
  return !future.test(text)
}

/** 見出しは40字以内。長い見出し(発言の丸写し)は本文の最初の句から作り直し、それも長ければ切る */
function shortHeading(title: string, body: string): string {
  const strip = (text: string): string => text.trim().replace(/[。．.]+$/u, '')
  const fits = (text: string): boolean => text !== '' && Array.from(text).length <= MAX_HEADING_CHARS
  const heading = strip(title)
  if (fits(heading)) return heading
  const clause = strip(body.split(/[。．]/u)[0] ?? '')
  if (fits(clause)) return clause
  const base = heading || clause
  return `${Array.from(base).slice(0, MAX_HEADING_CHARS - 1).join('')}…`
}

/**
 * 生成結果を不変条件へ揃える。捨てた・直した件数を返す(評価と校正画面の表示に使う)。
 */
export function enforceInvariants(
  input: ComposedMinutes,
  roster: SpeakerRoster,
  turns: readonly MinutesTurn[]
): { composed: ComposedMinutes; report: MinutesInvariantReport } {
  const report: MinutesInvariantReport = { internalSpeakerIds: 0, systemTexts: 0, longHeadings: 0, duplicateSentences: 0, droppedActions: 0 }
  const knownTurns = new Set(turns.map((turn) => turn.id))
  const turnText = new Map(turns.map((turn) => [turn.id, turn.text]))
  const names = new Set([...roster.entries.map((entry) => entry.name), ...roster.candidates])
  const seen: string[] = []

  const clean = (text: string): string => {
    const ids = countInternalSpeakerIds(text)
    report.internalSpeakerIds += ids
    return (ids ? replaceInternalSpeakerIds(text, roster) : text).replace(/[ \t]{2,}/gu, ' ').trim()
  }
  /** 文書全体で既出の文を落とす。全文が既出なら空文字 */
  const unique = (text: string): string => {
    const kept: string[] = []
    for (const sentence of splitSentences(text)) {
      if (canonicalMinutesText(sentence).length >= 6) {
        if (seen.some((previous) => minutesTextsEquivalent(previous, sentence))) { report.duplicateSentences += 1; continue }
        seen.push(sentence)
      }
      kept.push(sentence)
    }
    if (kept.length === 0) return ''
    return kept.join(/[。！？]$/u.test(kept[0]) ? '' : ' ')
  }
  const prose = (text: string): string => {
    const cleaned = clean(text)
    if (containsSystemText(cleaned)) { report.systemTexts += 1; return '' }
    return cleaned
  }
  const validTurns = (ids: readonly string[]): string[] => [...new Set(ids.filter((id) => knownTurns.has(id)))]

  const offTopic = new Set(validTurns(input.offTopicTurnIds))
  const actions = input.actions.flatMap((action) => {
    const task = prose(action.task)
    const turnIds = validTurns(action.turnIds)
    if (!task || turnIds.length === 0 || isStateNotTask(task)) { report.droppedActions += 1; return [] }
    const deduped = unique(task)
    if (!deduped) { report.droppedActions += 1; return [] }
    const owner = names.has(action.owner.trim()) ? action.owner.trim() : '未定'
    const evidence = turnIds.map((id) => turnText.get(id) ?? '').join('\n')
    const proposed = action.deadline.trim()
    const deadline = proposed && proposed !== '未定' && DEADLINE.test(proposed) && Array.from(proposed).length <= 20 && evidence.includes(proposed) ? proposed : '未定'
    return [{ owner, task: deduped, deadline, turnIds }]
  })
  const entries = (list: ComposedMinutes['decisions']) => list.flatMap((entry) => {
    const text = unique(prose(entry.text))
    const turnIds = validTurns(entry.turnIds)
    return text && turnIds.length ? [{ text, turnIds }] : []
  })
  const decisions = entries(input.decisions)
  const topics = input.topics.flatMap((topic) => {
    const turnIds = validTurns(topic.turnIds)
    if (turnIds.length === 0 || turnIds.every((id) => offTopic.has(id))) return []
    const summary = unique(prose(topic.summary))
    const points = topic.points.map((point) => unique(prose(point))).filter(Boolean)
    if (!summary && points.length === 0) return []
    let title = clean(topic.title)
    if (containsSystemText(title)) { report.systemTexts += 1; title = '' }
    const heading = shortHeading(title, summary || points[0] || '')
    if (heading !== title) report.longHeadings += 1
    return [{ title: heading, summary, points, turnIds }]
  })
  const openQuestions = entries(input.openQuestions)
  // 概要は本文の文を繰り返さない。すべて本文の繰り返しなら議題名から組む
  const overviewSeen: string[] = []
  let overview = splitSentences(prose(input.overview)).filter((sentence) => {
    if (canonicalMinutesText(sentence).length < 6) return true
    if ([...overviewSeen, ...seen].some((previous) => minutesTextsEquivalent(previous, sentence))) { report.duplicateSentences += 1; return false }
    overviewSeen.push(sentence)
    return true
  }).join('')
  // 出力上限で途中で切れた最後の文は落とす(1文だけなら残す)
  const overviewSentences = splitSentences(overview)
  if (overviewSentences.length > 1 && !/[。．.!！?？]$/u.test(overviewSentences.at(-1)!)) overview = overviewSentences.slice(0, -1).join('')
  if (!overview.trim() && topics.length) overview = `主な議題: ${topics.map((topic) => topic.title).join('、')}。`
  return {
    composed: {
      ...input,
      overview,
      topics,
      decisions,
      actions,
      openQuestions,
      offTopicTurnIds: [...offTopic],
      pendingTurnIds: validTurns(input.pendingTurnIds)
    },
    report
  }
}

/** Markdown 全体の検査(評価 Q1/Q5/Q8 と保存前の最終確認で共用)。文字起こし全文は対象外 */
export function markdownViolations(markdown: string): { internalSpeakerIds: number; systemTexts: number; duplicateSentences: number; longHeadings: number } {
  const body = markdown.split(/^#{2,3} 文字起こし全文\s*$/mu)[0]
  const lines = body.split('\n').map((line) => line.replace(/<!--[\s\S]*?-->/gu, '').trim())
  const prose = lines.filter((line) => line && !/^#{1,6} /u.test(line) && !/^- (?:日時|言語|参加者):/u.test(line))
  const text = prose.join('\n')
  const all: string[] = []
  let duplicateSentences = 0
  for (const line of prose) {
    for (const sentence of sentences(line.replace(/^[-*] (?:\[[ x]\] )?/u, '').replace(/\*\*/gu, ''))) {
      if (all.some((previous) => minutesTextsEquivalent(previous, sentence))) duplicateSentences += 1
      else all.push(sentence)
    }
  }
  const headings = lines.filter((line) => /^#{3,6} /u.test(line)).map((line) => line.replace(/^#{3,6} /u, '').replace(/（\d{2}:\d{2}〜）$/u, ''))
  return {
    // 見出し(「### S?の提案」)も顧客に見える。数えないと検査を素通りする
    internalSpeakerIds: countInternalSpeakerIds(text) + headings.reduce((sum, heading) => sum + countInternalSpeakerIds(heading), 0),
    systemTexts: prose.filter(containsSystemText).length + headings.filter(containsSystemText).length,
    duplicateSentences,
    longHeadings: headings.filter((heading) => Array.from(heading).length > MAX_HEADING_CHARS).length
  }
}
