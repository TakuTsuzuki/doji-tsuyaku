import type { TranscriptSegment, TranslationUpdate } from './types'

/**
 * Transcript IPC is an at-least-once, out-of-order stream.  The renderer must
 * therefore reconcile by id and audio time instead of treating arrival order
 * as display order.
 */
export function upsertTranscriptSegment(
  segments: TranscriptSegment[],
  incoming: TranscriptSegment
): TranscriptSegment[] {
  const index = segments.findIndex((segment) => segment.id === incoming.id)
  if (index >= 0 && segments[index].isFinal && !incoming.isFinal) return segments

  const previous = segments[index]
  const updated = previous ? { ...previous, ...incoming } : incoming
  if (previous && sameTranscriptValue(previous, updated)) return segments
  const next = [...segments]
  // S1-13(v2)①: 確定した行は確定した順に並び、確定済みの行の上へ後から割り込まない(読んだ行が跳ねない)。
  // 時系列(終了時刻)で並べるのは保存・議事録(compareTranscriptSegments)。会議中の表示は確定の順を守る
  if (previous?.isFinal && updated.isFinal) {
    next[index] = updated
  } else if (updated.isFinal) {
    if (previous) next.splice(index, 1)
    appendFinal(next, updated)
  } else if (!previous) {
    insertTranscript(next, updated)
  } else if (compareTranscriptSegments(previous, updated) === 0) {
    next[index] = updated
  } else {
    next.splice(index, 1)
    insertTranscript(next, updated)
  }
  return next
}

/** 確定列(先頭から続く確定行)の末尾へ置く。未確定の行は常にその後ろ */
function appendFinal(segments: TranscriptSegment[], segment: TranscriptSegment): void {
  const firstPartial = segments.findIndex((row) => !row.isFinal)
  segments.splice(firstPartial < 0 ? segments.length : firstPartial, 0, segment)
}

/**
 * S43-5(v2)/S72-5: ノート境界=`AppStatus.note.stamp`の変化。同じノートの再開(停止→開始)は
 * 発言ログを保ち、新しいノート(別stampまたはnull)で空にする。startMsはノート相対(S19-3)
 * なので、別ノートの行を持ち越すとstartMsソート(S1-13)が旧行を新行の間へ差し込む。
 * 旧v1は録音の開始遷移(listening false→true)を境界にしていた。
 */
export function transcriptAfterNoteChange(
  segments: TranscriptSegment[],
  prevNoteStamp: string | null | undefined,
  nextNoteStamp: string | null | undefined
): TranscriptSegment[] {
  return (prevNoteStamp ?? null) !== (nextNoteStamp ?? null) ? [] : segments
}

/**
 * S1-13(v2) 発言ログの前後関係(owner 2026-09-17 の裁定):
 *  1. **確定した発話は確定した順(完了時刻順)に並ぶ**。確定済みの行の上に、後から別の行が割り込まない。
 *  2. **未確定の発話は常に末尾**。確定した瞬間に確定列の末尾へ移る。
 *     「確定した文の前で未確定の文がうねうね書き換わる」状態を作らない。
 *  3. 表示時刻は「その発話を最初に観測した壁時計」(ノート開始起点)。provider の音声クロックは
 *     セッション再作成で 0 へ戻り、フレーム抑止(S7-4)で壁時計から遅れるので、整列に使わない。
 *
 * 旧 v1 は開始時刻順だったため、長い相手発話の途中に自分の短い発話が割り込み、
 * さらに音声クロックの遅れで**自分と相手が前後逆に見える**ことがあった。
 */
export function compareTranscriptSegments(a: TranscriptSegment, b: TranscriptSegment): number {
  if (a.isFinal !== b.isFinal) return a.isFinal ? -1 : 1
  const key = (segment: TranscriptSegment): number =>
    segment.isFinal ? segment.endMs ?? segment.startMs : segment.startMs
  const aKey = key(a)
  const bKey = key(b)
  if (aKey !== bKey) return aKey - bKey
  if (a.startMs !== b.startMs) return a.startMs - b.startMs
  return a.id.localeCompare(b.id)
}

export function applyTranslationUpdate(
  segments: TranscriptSegment[],
  update: TranslationUpdate
): TranscriptSegment[] {
  const index = segments.findIndex(segment => segment.id === update.segmentId)
  if (index < 0) return segments
  const segment = segments[index]
  return upsertTranscriptSegment(segments, {
    ...segment,
    translations: update.text ? { ...segment.translations, [update.lang]: update.text } : segment.translations,
    translationStates: { ...segment.translationStates, [update.lang]: update.state ?? (update.done ? 'done' : 'running') },
    translationOutcomes: update.outcome ? { ...segment.translationOutcomes, [update.lang]: update.outcome } : segment.translationOutcomes
  })
}

// IPC serializes objects, so equal translated/outcome values need not share references.
function sameTranscriptValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && sameTranscriptValue(a[key], b[key]))
}

function insertTranscript(segments: TranscriptSegment[], segment: TranscriptSegment): void {
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (compareTranscriptSegments(segments[middle], segment) <= 0) low = middle + 1
    else high = middle
  }
  segments.splice(low, 0, segment)
}
