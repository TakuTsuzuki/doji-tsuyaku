import type { EpochRegistry, EpochToken, ExternalEpochResult } from '../kernel/epoch'

export type UtteranceStage = 'capture' | 'stt' | 'translation' | 'tts' | 'route' | 'log'

export class UtteranceScope {
  private readonly cancellation = new AbortController()
  readonly signal = this.cancellation.signal
  private readonly committed = new Map<UtteranceStage, unknown>()

  private constructor(
    private readonly epochs: EpochRegistry,
    readonly token: EpochToken,
    private readonly onCancelled?: () => void
  ) {}

  static create(
    epochs: EpochRegistry,
    meeting: EpochToken,
    utteranceId: string,
    expectedEpoch: number | null,
    onCancelled?: () => void
  ) {
    const opened = epochs.openExpected({ kind: 'utterance', resourceId: `${meeting.key.resourceId}:${utteranceId}` }, expectedEpoch, [meeting])
    if (!opened.ok) return opened
    return { ok: true as const, scope: new UtteranceScope(epochs, opened.token, onCancelled) }
  }

  canCommit(): boolean { return !this.signal.aborted && this.epochs.canCommit(this.token) }

  commitStage<T>(stage: UtteranceStage, value: T): ExternalEpochResult<T> {
    if (!this.canCommit()) {
      return { ok: false, code: 'StaleEpoch', resource: this.token.key, expectedEpoch: this.epochs.currentEpoch(this.token.key), receivedEpoch: this.token.epoch }
    }
    this.committed.set(stage, value)
    return { ok: true, value }
  }

  value(stage: UtteranceStage): unknown { return this.committed.get(stage) }

  cancel(): void {
    if (this.signal.aborted) return
    this.epochs.seal(this.token)
    this.epochs.invalidate(this.token)
    this.cancellation.abort()
    this.onCancelled?.()
  }
}
