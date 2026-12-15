import { LANG_LABEL } from '../types'
import type { TranscriptSegment, UiLanguage } from '../types'
import { hideUnknownSpeakerForReader } from '../speakerLabel'
import { clock, type MinutesTurn } from './turns'
import { rosterName, type SpeakerRoster } from './roster'
import type { ComposedMinutes, MinutesDraftMeta } from './types'

/**
 * 詳細議事録 v2 の Markdown(MINUTES-REBUILD §3.4)。構成は旧版と同じ
 * (Next Action → 決定事項 → 概要 → 議題別の詳細 → 未解決の問い → 参加者 → 文字起こし全文)。
 * 根拠は旧版と同じ `<!-- sources: segmentId, … -->` で持つ(評価と後段の照合に使う)。
 * 人が読む・直す面(校正欄、議事録パネルとそのコピー、カレンダーのメモ)へは stripSourceComments で外して渡す(S5-3b)。
 */

function sourcesComment(turnIds: readonly string[], turns: ReadonlyMap<string, MinutesTurn>): string {
  const ids = [...new Set(turnIds.flatMap((id) => turns.get(id)?.segmentIds ?? []))]
    .map((id) => id.replace(/[^a-zA-Z0-9_.:-]/gu, ''))
    .filter(Boolean)
  return ids.length ? ` <!-- sources: ${ids.join(', ')} -->` : ''
}

const SOURCES_COMMENT = /[ \t]*<!--\s*sources:[^>]*-->/gu

/**
 * S5-3b: 根拠コメント(v1 の DetailedMinutesGenerator と v2 の本文が付ける `<!-- sources: … -->`)を外す。
 * プレーンテキストで表示・コピーすると記号の列に見えるため。コメントだけの行は行ごと消し、他の HTML コメントは残す
 */
export function stripSourceComments(markdown: string): string {
  return markdown
    .split('\n')
    .flatMap((line) => {
      const stripped = line.replace(SOURCES_COMMENT, '')
      if (stripped === line) return [line]
      return stripped.trim() ? [stripped.trimEnd()] : []
    })
    .join('\n')
}

/**
 * AP-154: ディスクから読み戻した議事録を人へ出す唯一の関門(履歴の閲覧・コピー、カレンダーのメモ)。
 * 以前のビルドが書いた minutes.md には根拠コメント・`S?`・`担当: null` が残っている。
 * 生成の出口を直しても過去のファイルは変わらないので、読み戻すたびにここを通す。
 */
export function minutesForReader(markdown: string, language: UiLanguage): string {
  return hideUnknownSpeakerForReader(stripSourceComments(markdown), language)
    .replace(/担当: (?:null|undefined) \/ /gu, '')
}

function firstStart(turnIds: readonly string[], turns: ReadonlyMap<string, MinutesTurn>): number | null {
  const starts = turnIds.flatMap((id) => turns.get(id)?.startMs ?? [])
  return starts.length ? Math.min(...starts) : null
}

function list(lines: string[]): string {
  return lines.length ? lines.join('\n') : 'なし'
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function minutesDateLabel(startedAtMs: number): { date: string; time: string } {
  const at = new Date(startedAtMs)
  return {
    date: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`,
    time: `${pad2(at.getHours())}:${pad2(at.getMinutes())}`
  }
}

/** 議事録本文(見出しレベル 2 起点)。文字起こしは含まない */
export function renderComposedMinutes(composed: ComposedMinutes, roster: SpeakerRoster, turns: readonly MinutesTurn[]): string {
  const byId = new Map(turns.map((turn) => [turn.id, turn]))
  const actions = composed.actions.map((action) =>
    `- [ ] **${action.task}**（担当: ${action.owner} / 期限: ${action.deadline}）${sourcesComment(action.turnIds, byId)}`)
  const decisions = composed.decisions.map((entry) => `- ${entry.text}${sourcesComment(entry.turnIds, byId)}`)
  const topics = composed.topics
    .map((topic) => ({ topic, start: firstStart(topic.turnIds, byId) }))
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
    .flatMap(({ topic, start }) => [
      `### ${topic.title}${start === null ? '' : `（${clock(start)}〜）`}`,
      ...(topic.summary ? [topic.summary] : []),
      ...topic.points.map((point) => `- ${point}`),
      ...(sourcesComment(topic.turnIds, byId) ? [sourcesComment(topic.turnIds, byId).trim()] : []),
      ''
    ])
  const questions = composed.openQuestions.map((entry) => `- ${entry.text}${sourcesComment(entry.turnIds, byId)}`)
  const participants = roster.entries.map((entry) =>
    `- ${entry.name}${entry.speaker === 'me' && entry.name !== '自分' ? '（自分）' : ''}`)
  return [
    '## 🎯 Next Action（最重要）',
    list(actions),
    '',
    '## ✅ 決定事項',
    list(decisions),
    '',
    '## 📋 概要',
    composed.overview || 'なし',
    '',
    '## 💬 議事詳細',
    ...(topics.length ? topics : ['なし', '']),
    '## ❓ 未解決の問い',
    list(questions),
    '',
    '## 👥 参加者',
    list(participants)
  ].join('\n')
}

/** 文字起こし全文(話者は名簿の名前) */
export function renderRosterTranscript(segments: readonly TranscriptSegment[], roster: SpeakerRoster): string {
  return segments
    .filter((segment) => segment.isFinal && segment.text.trim())
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
    .map((segment) => `- **[${clock(segment.startMs)}] ${rosterName(roster, segment.speaker)}**: ${segment.text.trim()}`)
    .join('\n')
}

/** 保存する 1 ファイル(表題・メタ・議事録・文字起こし全文) */
export function renderMinutesFile(
  meta: MinutesDraftMeta,
  minutesBody: string,
  segments: readonly TranscriptSegment[],
  roster: SpeakerRoster
): string {
  const { date, time } = minutesDateLabel(meta.startedAtMs)
  const meetingLang = meta.meetingLang === 'auto' ? '自動' : LANG_LABEL[meta.meetingLang]
  return [
    `# ${meta.title}`,
    '',
    `- 日時: ${date} ${time}(所要 約${meta.durationMin}分)`,
    `- 言語: 相手=${meetingLang} / 自分=${LANG_LABEL[meta.myLang]}`,
    `- 参加者: ${roster.entries.map((entry) => entry.name).join('、')}`,
    ...(meta.calendarTitle ? [`- 予定: ${meta.calendarTitle}`] : []),
    '',
    '## 議事録',
    '',
    minutesBody.replace(/^(#{2,5}) /gmu, '$1# '),
    '',
    '## 文字起こし全文',
    '',
    renderRosterTranscript(segments, roster),
    ''
  ].join('\n')
}

/** 校正画面で名前を付け直したとき、編集済み本文の旧名を新名へ置き換える */
export function replaceName(markdown: string, from: string, to: string): string {
  const source = from.trim()
  const target = to.trim()
  if (!source || !target || source === target) return markdown
  return markdown.split(source).join(target)
}
