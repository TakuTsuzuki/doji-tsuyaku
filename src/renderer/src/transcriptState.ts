import { applyTranslationUpdate, compareTranscriptSegments, upsertTranscriptSegment } from '@shared/transcriptTimeline'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'

type Change =
  | { kind: 'upsert'; segment: TranscriptSegment }
  | { kind: 'translate'; update: TranslationUpdate }
  | { kind: 'remove'; id: string }

function apply(segments: TranscriptSegment[], change: Change): TranscriptSegment[] {
  switch (change.kind) {
    case 'upsert': return upsertTranscriptSegment(segments, change.segment)
    case 'translate': return applyTranslationUpdate(segments, change.update)
    case 'remove': return segments.some(s => s.id === change.id)
      ? segments.filter(s => s.id !== change.id) : segments
  }
}

/** One window's read projection; live changes win over an in-flight initial read. */
export class TranscriptState {
  private segments: TranscriptSegment[] = []
  private pending: { changes: Change[] } | null = null
  private readonly listeners = new Set<() => void>()
  getSnapshot = (): TranscriptSegment[] => this.segments
  hasFinal = (): boolean => this.segments.some(segment => segment.isFinal)
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  beginHydration(): { commit: (snapshot: TranscriptSegment[]) => boolean; cancel: () => void } {
    const pending = this.pending = { changes: [] as Change[] }
    return {
      commit: (snapshot) => {
        if (this.pending !== pending) return false
        this.pending = null
        // 再読込の初期表示は時系列(保存・議事録と同じ順)。会議中の確定の順は main が持たないので再現しない
        const initial = [...snapshot].sort(compareTranscriptSegments).reduce(upsertTranscriptSegment, [])
        this.replace(pending.changes.reduce(apply, initial))
        return true
      },
      cancel: () => { if (this.pending === pending) this.pending = null }
    }
  }
  upsert(segment: TranscriptSegment): void { this.change({ kind: 'upsert', segment }) }
  translate(update: TranslationUpdate): void { this.change({ kind: 'translate', update }) }
  remove(id: string): void { this.change({ kind: 'remove', id }) }
  reset(): void {
    this.pending = null
    if (this.segments.length) this.replace([])
  }
  private change(change: Change): void {
    if (this.pending) {
      // A stalled IPC read must not accumulate an unbounded replay queue.
      // The connection can request a fresh snapshot when commit returns false.
      if (this.pending.changes.length >= 1024) this.pending = null
      else this.pending.changes.push(change)
    }
    this.replace(apply(this.segments, change))
  }
  private replace(next: TranscriptSegment[]): void {
    if (next === this.segments) return
    this.segments = next
    for (const listener of this.listeners) listener()
  }
}
