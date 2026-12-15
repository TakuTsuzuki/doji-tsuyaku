import type { UiLanguage } from './types'
import { uiText } from './uiLanguage'
/**
 * S35-9: 保持ポリシーの純ロジック。
 * 音声合計が上限を超えたら**古い会議の音声だけ**を自動削除する。
 * 文字起こし・翻訳・議事録はユーザーが会議を削除するまで保持する。
 * `audioProtected`(S35-2のmetaイベント)付きの会議は、それだけで上限を超えていても
 * **絶対に選ばない**(ユーザーの明示マークは上限より強い)。
 */

export interface MeetingAudioUsage {
  stamp: string
  audioBytes: number
  startedAtMs: number
  audioProtected: boolean
}

/** S35-9: 製品実装と利用者向け説明が共有する音声保持上限。 */
export const AUDIO_RETENTION_MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024

/** User-facing retention text uses the same limit as the pruning policy. */
export function localMeetingRetentionDisclosure(language: UiLanguage): string {
  return uiText(language,
    '録音音声は合計{0}までです。上限を超えると、古い未保護のWAVから順に完全に削除されます。文字起こし・翻訳・議事録は、会議を削除するまで保持されます。',
    'Audio recordings are kept up to {0} in total. Above this limit, the oldest unprotected WAV files are permanently deleted. Transcripts, translations, and minutes are kept until you delete the meeting.',
    { 0: formatAudioBytes(AUDIO_RETENTION_MAX_TOTAL_BYTES) })
}

/** 合計が上限に収まるまで、保護されていない古い会議のstampを順に返す */
export function selectAudioPrunableMeetings(
  meetings: MeetingAudioUsage[],
  maxTotalBytes: number
): string[] {
  const sorted = [...meetings].sort((a, b) => a.startedAtMs - b.startedAtMs)
  let total = sorted.reduce((sum, m) => sum + m.audioBytes, 0)
  const prune: string[] = []
  for (const m of sorted) {
    if (total <= maxTotalBytes) break
    if (m.audioProtected || m.audioBytes === 0) continue
    prune.push(m.stamp)
    total -= m.audioBytes
  }
  return prune
}

/** 一覧のサイズ表示(音声容量)。0は空文字(バッジを出さない) */
export function formatAudioBytes(bytes: number): string {
  if (bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) {
    const gb = mb / 1024
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10}GB`
  }
  if (mb >= 1) return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10}MB`
  return `${Math.round(mb * 10) / 10}MB`
}
