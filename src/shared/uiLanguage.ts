import { CORE_LANGUAGE_METADATA, SELECTABLE_LANGUAGE_IDS } from './coreLanguages'
import type { UiLanguage, UiLanguagePreference } from './types'
import zh from './locales/zh-Hans.json'
import ko from './locales/ko.json'
import es from './locales/es.json'
import fr from './locales/fr.json'
import de from './locales/de.json'
import pt from './locales/pt-BR.json'
import hi from './locales/hi.json'
import id from './locales/id.json'
import vi from './locales/vi.json'
import ar from './locales/ar.json'

export const UI_LANGUAGES: readonly UiLanguage[] = SELECTABLE_LANGUAGE_IDS
export const UI_LANGUAGE_NAMES: Readonly<Record<UiLanguage, string>> = {
  en: 'English', ja: '日本語', 'zh-Hans': '简体中文', ko: '한국어', es: 'Español', fr: 'Français',
  de: 'Deutsch', 'pt-BR': 'Português (Brasil)', hi: 'हिन्दी', id: 'Bahasa Indonesia', vi: 'Tiếng Việt', ar: 'العربية'
}
export const UI_MESSAGES: Readonly<Record<Exclude<UiLanguage, 'en' | 'ja'>, Readonly<Record<string, string>>>> = {
  'zh-Hans': zh, ko, es, fr, de, 'pt-BR': pt, hi, id, vi, ar
}

export function isUiLanguagePreference(value: unknown): value is UiLanguagePreference {
  return value === 'system' || UI_LANGUAGES.some(language => language === value)
}

/** UI locale only. Meeting speech languages have their own preferences and capabilities. */
export function resolveUiLanguage(preference: UiLanguagePreference, systemLanguage: string): UiLanguage {
  if (preference !== 'system' && UI_LANGUAGES.includes(preference)) return preference
  try {
    const locale = new Intl.Locale(systemLanguage.replaceAll('_', '-'))
    if (locale.language === 'zh') return locale.maximize().script === 'Hans' ? 'zh-Hans' : 'en'
    if (locale.language === 'pt') return 'pt-BR'
    return UI_LANGUAGES.find(language => language === locale.language) ?? 'en'
  } catch {
    return 'en'
  }
}

export type UiTextValues = Readonly<Record<string, string | number>>

/** English source text is the stable catalog key. Values are inserted only after translation. */
export function uiText(language: UiLanguage, japanese: string, english: string, values: UiTextValues = {}): string {
  const message = language === 'ja' ? japanese : language === 'en' ? english : UI_MESSAGES[language]?.[english] ?? english
  return message.replace(/\{(\w+)\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token)
}

/** D-8(監査 2026-09-29): 画面言語の書字方向。言語表(CORE_LANGUAGE_METADATA)が唯一の正本 */
export function uiLanguageDirection(language: UiLanguage): 'ltr' | 'rtl' {
  return CORE_LANGUAGE_METADATA[language].direction
}

