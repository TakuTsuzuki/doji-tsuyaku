import { uiText } from '@shared/uiLanguage'
import { LANG_LABEL, type Lang, type TranscriptSegment, type TranslationTerminalOutcome, type UiLanguage } from './types'

/**
 * S66-2: failed translations are a visible segment state with one retry action.
 * The retry is a transition of the existing per-language translation state
 * (`failed` → `queued`); the renderer dispatches a typed request and owns no
 * retry state of its own. Main re-submits the segment through the same lane
 * (`remote` / `me`) with the same source language (CORE-4/CORE-5).
 */

export type TranslationFailure = Extract<TranslationTerminalOutcome, { kind: 'failed' }>
export type TranslationFailureReason = TranslationFailure['reason']

export const TRANSLATION_FAILURE_REASONS: readonly TranslationFailureReason[] = [
  'dependency-unavailable', 'rate-limited', 'unauthorized', 'invalid-output', 'adapter-failed'
]

export interface TranslationRetryRequest {
  readonly segmentId: string
  readonly lang: Lang
}

export type TranslationRetryNoopReason = 'unknown_segment' | 'not_final' | 'not_requested' | 'in_flight' | 'done'

export type TranslationRetryDecision =
  | { readonly kind: 'retry'; readonly segment: TranscriptSegment; readonly track: 'remote' | 'me'; readonly lang: Lang }
  | { readonly kind: 'noop'; readonly because: TranslationRetryNoopReason }

/** Result main reports back to the renderer; `invalid_request` covers malformed IPC payloads. */
export type TranslationRetryResult =
  | { readonly kind: 'retry'; readonly segmentId: string; readonly lang: Lang }
  | { readonly kind: 'noop'; readonly because: TranslationRetryNoopReason | 'invalid_request' }

export function parseTranslationRetryRequest(value: unknown): TranslationRetryRequest | null {
  if (typeof value !== 'object' || value === null) return null
  const { segmentId, lang } = value as Record<string, unknown>
  if (typeof segmentId !== 'string' || segmentId.length === 0) return null
  if (typeof lang !== 'string' || lang === 'auto' || !(lang in LANG_LABEL)) return null
  return { segmentId, lang: lang as Lang }
}

/** Pure state transition: only a final segment whose `lang` translation is `failed` may be re-queued. */
export function decideTranslationRetry(
  segment: TranscriptSegment | undefined,
  lang: Lang
): TranslationRetryDecision {
  if (!segment) return { kind: 'noop', because: 'unknown_segment' }
  if (!segment.isFinal) return { kind: 'noop', because: 'not_final' }
  if (segment.lang === lang) return { kind: 'noop', because: 'not_requested' }
  const state = segment.translationStates?.[lang]
  if (state === undefined) return { kind: 'noop', because: 'not_requested' }
  if (state === 'done') return { kind: 'noop', because: 'done' }
  if (state === 'queued' || state === 'running') return { kind: 'noop', because: 'in_flight' }
  return {
    kind: 'retry',
    lang,
    track: segment.speaker === 'me' ? 'me' : 'remote',
    segment: { ...segment, translationStates: { ...segment.translationStates, [lang]: 'queued' } }
  }
}

/** Shared by the listen lane and the consecutive lane so both report the same closed reasons. */
export function classifyTranslationFailure(error: unknown): TranslationFailure {
  const status = typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status
    : null
  const code = String((error as { code?: unknown })?.code ?? '').toLowerCase()
  const message = String((error as Error)?.message ?? '')
  if (message.includes('translation-invalid-output')) return { kind: 'failed', retryable: true, reason: 'invalid-output' }
  if (status === 401 || status === 403 || code.includes('auth')) return { kind: 'failed', retryable: false, reason: 'unauthorized' }
  if (status === 429 || code.includes('rate')) return { kind: 'failed', retryable: true, reason: 'rate-limited' }
  if (status !== null && status >= 500) return { kind: 'failed', retryable: true, reason: 'dependency-unavailable' }
  return { kind: 'failed', retryable: true, reason: 'adapter-failed' }
}

/** One short user-facing sentence per closed reason; never a raw error message. */
export function translationFailureText(reason: TranslationFailureReason, language: UiLanguage): string {
  const t = uiText.bind(null, language)
  switch (reason) {
    case 'dependency-unavailable': return t('接続できず訳せませんでした', 'Could not connect to translate')
    case 'rate-limited': return t('混雑のため訳せませんでした', 'Translation was rate-limited')
    case 'unauthorized': return t('APIキーが受け付けられず訳せませんでした', 'The API key was rejected')
    case 'invalid-output': return t('訳文を受け取れませんでした', 'No translation was returned')
    case 'adapter-failed': return t('翻訳エンジンの応答がありませんでした', 'The translation engine did not respond')
  }
}
