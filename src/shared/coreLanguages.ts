export const CORE_LANGUAGE_IDS = [
  'en',
  'ja',
  'zh-Hans',
  'ko',
  'es',
  'fr',
  'de',
  'pt-BR',
  'hi',
  'id',
  'vi',
  'ar'
] as const

export type CoreLanguageId = (typeof CORE_LANGUAGE_IDS)[number]

// Current product support. CORE_LANGUAGE_IDS remains the history/wire compatibility vocabulary.
export const SELECTABLE_LANGUAGE_IDS = ['en', 'ja', 'zh-Hans', 'ko', 'es', 'fr', 'de', 'pt-BR'] as const

export type SelectableLanguageId = (typeof SELECTABLE_LANGUAGE_IDS)[number]

export type LanguageTextDirection = 'ltr' | 'rtl'

export interface CoreLanguageMetadata {
  readonly id: CoreLanguageId
  readonly labelJa: string
  readonly endonym: string
  readonly direction: LanguageTextDirection
}

export const CORE_LANGUAGE_METADATA = {
  en: { id: 'en', labelJa: '英語', endonym: 'English', direction: 'ltr' },
  ja: { id: 'ja', labelJa: '日本語', endonym: '日本語', direction: 'ltr' },
  'zh-Hans': { id: 'zh-Hans', labelJa: '中国語（簡体字）', endonym: '简体中文', direction: 'ltr' },
  ko: { id: 'ko', labelJa: '韓国語', endonym: '한국어', direction: 'ltr' },
  es: { id: 'es', labelJa: 'スペイン語', endonym: 'español', direction: 'ltr' },
  fr: { id: 'fr', labelJa: 'フランス語', endonym: 'français', direction: 'ltr' },
  de: { id: 'de', labelJa: 'ドイツ語', endonym: 'Deutsch', direction: 'ltr' },
  'pt-BR': {
    id: 'pt-BR',
    labelJa: 'ポルトガル語（ブラジル）',
    endonym: 'português do Brasil',
    direction: 'ltr'
  },
  hi: { id: 'hi', labelJa: 'ヒンディー語', endonym: 'हिन्दी', direction: 'ltr' },
  id: { id: 'id', labelJa: 'インドネシア語', endonym: 'Bahasa Indonesia', direction: 'ltr' },
  vi: { id: 'vi', labelJa: 'ベトナム語', endonym: 'Tiếng Việt', direction: 'ltr' },
  ar: { id: 'ar', labelJa: 'アラビア語', endonym: 'العربية', direction: 'rtl' }
} as const satisfies Record<CoreLanguageId, CoreLanguageMetadata>

const CORE_LANGUAGE_ID_SET: ReadonlySet<string> = new Set(CORE_LANGUAGE_IDS)
const SELECTABLE_LANGUAGE_ID_SET: ReadonlySet<string> = new Set(SELECTABLE_LANGUAGE_IDS)

export function isCoreLanguageId(value: unknown): value is CoreLanguageId {
  return typeof value === 'string' && CORE_LANGUAGE_ID_SET.has(value)
}

export function isSelectableLanguageId(value: unknown): value is SelectableLanguageId {
  return typeof value === 'string' && SELECTABLE_LANGUAGE_ID_SET.has(value)
}
