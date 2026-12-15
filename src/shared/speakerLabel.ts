import { uiText } from '@shared/uiLanguage'
import type { Lang, UiLanguage } from '@shared/types'
/**
 * Internal speaker IDs are deliberately anonymous and may be uncertain (`S?`).
 * Never expose that implementation sentinel in customer-facing text.
 */
export function displaySpeakerLabel(speaker: string, language: UiLanguage = 'ja'): string {
  const normalized = speaker.trim()
  if (normalized === 'me') return uiText(language, '自分', 'Me')
  if (normalized === '' || normalized === 'S?') return uiText(language, '相手', 'Other')
  const numbered = /^S(\d+)$/.exec(normalized)
  return numbered ? `${uiText(language, '相手', 'Other')} ${numbered[1]}` : normalized
}

/**
 * 話者が特定できないときの内部 sentinel。顧客向けの文には**出さない**
 * (owner 2026-09-17:「S? という表記は意味不明で、システムが壊れている不安を与える」)。
 */
export function isUnknownSpeaker(speaker: string): boolean {
  const normalized = speaker.trim()
  return normalized === '' || normalized === 'S?'
}

/** 議事録の言語 → 表示名を引く UI 言語(カタログの言語) */
const UI_LANGUAGE_FOR_LANG: Record<Lang, UiLanguage> = {
  en: 'en', ja: 'ja', zh: 'zh-Hans', ko: 'ko', es: 'es', fr: 'fr', de: 'de', pt: 'pt-BR', hi: 'hi', id: 'id', vi: 'vi', ar: 'ar'
}
const UI_LANGUAGES = Object.values(UI_LANGUAGE_FOR_LANG)

/**
 * S5-3c: 議事録の LLM へ渡す話者名。内部 ID を渡すと LLM は `S?` を人名として本文に書く
 * (owner 2026-09-28「S? が永久に出てくる」)。議事録の言語の表示名にする(CORE-5。監査 2026-09-29 N4:
 * 旧実装は ja 以外を英語に決め打ちし、中国語の議事録に "Other" と書いていた)。
 */
export function minutesSpeakerLabel(speaker: string, lang: Lang): string {
  return displaySpeakerLabel(speaker, UI_LANGUAGE_FOR_LANG[lang] ?? 'en')
}

const compactLabel = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase()

/** LLM が表示名(「相手 1」「自分」)で返した帰属を内部 ID へ戻す。該当が無ければそのまま返す */
export function speakerForLabel(candidate: string, speakers: Iterable<string>): string {
  const wanted = compactLabel(candidate)
  for (const speaker of speakers) {
    if (UI_LANGUAGES.some((language) => compactLabel(displaySpeakerLabel(speaker, language)) === wanted)) return speaker
  }
  return candidate
}

/** 内部 ID か表示名そのもの(人の名前ではない)。参加者名や推定帰属として採らない。表示名は全 UI 言語で判定する */
export function isSpeakerPlaceholder(candidate: string): boolean {
  const normalized = candidate.normalize('NFKC').trim()
  if (/^(?:me|S[?？]|S\d+)$/iu.test(normalized)) return true
  const compact = compactLabel(normalized)
  return UI_LANGUAGES.some((language) => {
    const other = compactLabel(uiText(language, '相手', 'Other'))
    return compact === compactLabel(uiText(language, '自分', 'Me')) || compact === other ||
      (compact.startsWith(other) && /^\d+$/u.test(compact.slice(other.length)))
  })
}

/**
 * S5-3c: 議事録の出口の関門。LLM が本文に書いた `S?` / `S？` を表示名(「相手」)へ置き換える。
 * `S?` は発話の本文には現れない内部値なので、置き換えても原文の語を壊さない。
 */
export function replaceUnknownSpeakerSentinel(text: string, lang: Lang): string {
  return scrubUnknownSpeaker(text, minutesSpeakerLabel('S?', lang))
}

/**
 * AP-154: `S?` の表記ゆれを含む唯一の型。全角(`Ｓ？`)・間の空白(`S ?`)も拾う。
 * v1 の出口・v2 の不変条件・ディスクからの読み戻し・件名が同じ型を使い、経路ごとに取りこぼさない。
 * 小文字の `s?` は英語の所有格(`what's?`)と区別できないので対象にしない。
 */
export const UNKNOWN_SPEAKER_TOKEN = /[SＳ][ \t]?[?？]/u
const UNKNOWN_SPEAKER_IN_TEXT = new RegExp(
  // 「S? は」の空白は ID を語として区切るためのもの。日本語の文字が続くなら詰める(「相手は」)
  `(^|[^A-Za-z0-9Ａ-Ｚａ-ｚ０-９])${UNKNOWN_SPEAKER_TOKEN.source}(?:[ \\t　]+(?=[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}、。]))?`,
  'gu'
)

/** 本文の `S?`(表記ゆれを含む)を表示名へ置き換える */
export function scrubUnknownSpeaker(text: string, label: string): string {
  return text.replace(UNKNOWN_SPEAKER_IN_TEXT, (_match, lead: string) => `${lead}${label}`)
}

/** 本文に残った `S?`(表記ゆれを含む)の数。全経路の検査で使う */
export function countUnknownSpeaker(text: string): number {
  return [...text.matchAll(UNKNOWN_SPEAKER_IN_TEXT)].length
}

/**
 * AP-154: ディスクから読み戻した議事録(履歴の閲覧・コピー・カレンダーのメモ)の関門。
 * 以前のビルドが書いた minutes.md には `S?` が残っている。生成の出口だけでなく、人が読む面へ出す直前でも消す。
 */
export function hideUnknownSpeakerForReader(text: string, language: UiLanguage): string {
  return scrubUnknownSpeaker(text, displaySpeakerLabel('S?', language))
}

