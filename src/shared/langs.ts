import type { Lang, ListenLang } from './types'
import { PRODUCT_TO_WIRE_V1 } from './generated/languageCapabilities'
import { hasSpeech, isNoiseText } from './segmentMerge'

const supportedLangs: ReadonlySet<string> = new Set(Object.values(PRODUCT_TO_WIRE_V1))

const whisperLanguageNames: Readonly<Record<string, Lang>> = {
  english: 'en',
  japanese: 'ja',
  chinese: 'zh',
  mandarin: 'zh',
  korean: 'ko',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  portuguese: 'pt',
  hindi: 'hi',
  indonesian: 'id',
  vietnamese: 'vi',
  arabic: 'ar'
}

export interface SttGateInput {
  speaker: 'me' | 'remote'
  isFinal: boolean
  text: string
  /** provider境界で正規化済みの言語判定値。旧経路との互換のためゲートでも防御的に正規化する。 */
  lang: string | undefined
}

/** S1-6: Listenが受け入れるカタログ掲載認識言語かを判定する型ガード。 */
export function isSupportedLang(lang: string | undefined): lang is Lang {
  return lang !== undefined && supportedLangs.has(lang)
}

/** S1-4: STTのlanguage応答(コード・地域付きコード・英語名)をwire言語コードへ正規化 */
export function normalizeLang(raw?: string): Lang | undefined {
  const normalized = (raw ?? '').trim().toLowerCase().replaceAll('_', '-')
  if (isSupportedLang(normalized)) return normalized

  const named = whisperLanguageNames[normalized]
  if (named) return named

  const base = normalized.split('-', 1)[0]
  return isSupportedLang(base) ? base : undefined
}

/**
 * Realtime auto transcription may omit language metadata.  Use a conservative
 * script fallback so Japanese is not sent to a Japanese translator and shown
 * as a fake paraphrase.  Ambiguous punctuation/numbers remain unknown.
 */
export function inferSupportedLang(text: string): Lang | undefined {
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja'
  if (/\p{Script=Han}/u.test(text)) return 'zh'
  if (/\p{Script=Hangul}/u.test(text)) return 'ko'
  if (
    /[A-Za-z]/u.test(text) &&
    !/[\u3040-\u30ff\p{Script=Han}\p{Script=Hangul}]/u.test(text)
  ) return 'en'
  return undefined
}

/**
 * S2-1(v2): 翻訳ターゲットの決定(一般化)。両発話laneの訳保存(S3 v3)に合わせ、
 * {自分の言語} ∪ {相手の言語(auto時はなし)} から原文言語を除いたものを生成する。
 * 旧仕様の {ja,en} 固定は廃止(相手=中文のとき中文訳が生成されない実地バグの原因)。
 */
export function translationTargets(
  segLang: ListenLang | undefined,
  myLang: Lang,
  meetingLang?: Lang
): Lang[] {
  const targets: Lang[] = []
  for (const l of [myLang, meetingLang]) {
    if (l && !targets.includes(l) && l !== segLang) targets.push(l)
  }
  return targets
}

/**
 * S45-2: 本文の文字種が対応言語を一意に示す場合だけ返す(ラベル補正用)。
 * whisperの言語ラベルは短い発話で誤る(実測: 1.4秒の日本語相槌にlang=ko)。
 * 補正は かな=ja / ハングル=ko だけに絞る:
 * - 漢字のみはja/zh判別不能なので上書きしない
 * - ラテン文字は未対応言語(is/de/fr等)と区別できず、enへ上書きすると
 *   未対応言語幻覚を弾くゲート(S1-6)を無効化するため上書きしない
 */
export function unambiguousScriptLang(text: string): Lang | undefined {
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja'
  if (/\p{Script=Hangul}/u.test(text)) return 'ko'
  return undefined
}

/**
 * S45-2: STTの言語ラベルを本文スクリプトで補正する。
 * ラベルと本文が明確に矛盾するときだけ本文を優先する(曖昧なら常にラベル)。
 */
export function correctSttLang(label: Lang | undefined, text: string): Lang | undefined {
  const script = unambiguousScriptLang(text)
  if (script && label && script !== label) return script
  return label ?? script
}

/** S1-8(v2): partial/final共通のSTTゲート。accept以外は表示・翻訳・議事録へ出さない。 */
export function gateSttEvent(
  e: SttGateInput,
  myLang: Lang,
  meetingLang: ListenLang
): 'accept' | 'drop' {
  if (e.isFinal && isNoiseText(e.text)) return 'drop'
  // AP-152: 句読点だけの速報も出さない(空の速報は従来どおり通す)
  if (!e.isFinal && e.text.trim() && !hasSpeech(e.text)) return 'drop'
  if (e.lang === undefined) return 'accept'

  // S45-2: ラベルと本文スクリプトの明確な矛盾は本文を優先する
  const normalized = correctSttLang(normalizeLang(e.lang), e.text)
  if (e.speaker === 'remote') {
    return meetingLang === 'auto' && !normalized ? 'drop' : 'accept'
  }

  if (!normalized) return 'drop'
  if (meetingLang === 'auto') return 'accept'
  return normalized === myLang || normalized === meetingLang ? 'accept' : 'drop'
}

/** S11-2: 既に生成済みの訳を除いた、追加生成が必要なターゲット */
export function missingTranslationTargets(
  targets: Lang[],
  existing?: Partial<Record<Lang, string>>
): Lang[] {
  return targets.filter((t) => existing?.[t] === undefined)
}
