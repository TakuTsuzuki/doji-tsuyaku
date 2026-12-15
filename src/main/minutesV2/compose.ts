import type { Lang, TranscriptSegment } from '@shared/types'
import type { CalendarCandidateEvent } from '@shared/history'
import { buildTurns, type MinutesTurn } from '@shared/minutesV2/turns'
import { buildRoster, type SpeakerRoster } from '@shared/minutesV2/roster'
import { enforceInvariants } from '@shared/minutesV2/invariants'
import { namesFromTitle } from '@shared/minutesV2/roster'
import type { ComposedMinutes, MinutesBackend, MinutesInvariantReport } from '@shared/minutesV2/types'
import type { Llm } from '../pipeline/llm'
import { composeCloudMinutes } from './cloudComposer'
import { composeLocalMinutes, type LocalWork } from './localComposer'

/**
 * 詳細議事録 v2 の生成(MINUTES-REBUILD §3)。アプリの書き出しと評価スクリプトが同じ関数を通る。
 * 入力: 確定 segment・予定・用語 → 出力: 不変条件を満たした構造と名簿。
 */

export interface ComposeDraftInput {
  segments: readonly TranscriptSegment[]
  backend: MinutesBackend
  llm: Llm
  lang: Lang
  calendar: CalendarCandidateEvent | null
  /** profile の glossary など、正しい表記の語 */
  glossary: readonly string[]
  work?: LocalWork
  onWork?: (work: LocalWork) => void
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export interface ComposeDraftResult {
  composed: ComposedMinutes
  report: MinutesInvariantReport
  roster: SpeakerRoster
  turns: MinutesTurn[]
}

/** 用語表: 出席者名・題名の名前・profile の語 */
export function glossaryFor(calendar: CalendarCandidateEvent | null, roster: SpeakerRoster, extra: readonly string[]): string[] {
  const title = namesFromTitle(calendar?.title ?? '')
  const names = [
    ...roster.entries.map((entry) => entry.name).filter((name) => name !== '自分' && !/^相手\d*$/u.test(name)),
    ...roster.candidates,
    ...title.honorific.map((name) => name.replace(/(?:さん|様|さま|先生|氏|くん|君|ちゃん)$/u, '')),
    // S5-4: 敬称なしの語が名前らしいのは、題名が敬称付きで人を名指ししているときだけ(「代休（9/23）」の「代休」は名前ではない)
    ...(title.honorific.length ? title.bare : []),
    ...(calendar?.attendees ?? []).flatMap((attendee) => attendee.name ? [attendee.name] : [])
  ]
  return [...new Set([...names, ...extra].map((term) => term.trim()).filter((term) => term.length >= 2))].slice(0, 200)
}

export async function composeDraft(input: ComposeDraftInput): Promise<ComposeDraftResult> {
  const turns = buildTurns(input.segments)
  const roster = buildRoster([...new Set(input.segments.map((segment) => segment.speaker))], input.calendar)
  const composeInput = {
    turns,
    roster,
    lang: input.lang,
    glossary: glossaryFor(input.calendar, roster, input.glossary),
    signal: input.signal,
    onProgress: input.onProgress
  }
  const composed = input.backend === 'local'
    ? await composeLocalMinutes(input.llm, composeInput, { work: input.work, onWork: input.onWork })
    : { ...await composeCloudMinutes(input.llm, composeInput), backend: input.backend }
  const checked = enforceInvariants(composed, roster, turns)
  return { ...checked, roster, turns }
}
