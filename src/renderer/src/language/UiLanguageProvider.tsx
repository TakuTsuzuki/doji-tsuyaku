import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { UiLanguage, UiLanguagePreference } from '@shared/types'
import { IPC } from '@shared/ipc'
import { resolveUiLanguage, isUiLanguagePreference, uiText, type UiTextValues, uiLanguageDirection } from '@shared/uiLanguage'

export type { UiLanguage } from '@shared/types'
export { resolveUiLanguage } from '@shared/uiLanguage'

interface UiLanguageContextValue {
  preference: UiLanguagePreference
  language: UiLanguage
  locale: string
  ready: boolean
  setPreference(preference: UiLanguagePreference): void
  text(japanese: string, english: string, values?: UiTextValues): string
}

const UiLanguageContext = createContext<UiLanguageContextValue>({
  preference: 'ja',
  language: 'ja',
  locale: 'ja-JP',
  ready: true,
  setPreference: () => undefined,
  text: (japanese, english, values) => uiText('ja', japanese, english, values)
})

export function useUiLanguage(): UiLanguageContextValue {
  return useContext(UiLanguageContext)
}

export function UiLanguageProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [preference, setPreferenceState] = useState<UiLanguagePreference>('ja')
  const [ready, setReady] = useState(false)
  const systemLanguage = navigator.language || 'en-US'
  const language = resolveUiLanguage(preference, systemLanguage)

  useEffect(() => {
    let current = true
    const preference = window.cockpit
      ? window.cockpit.getSettings().then((settings) => settings.uiLanguage)
      : (window.captionRail ?? window.meetingActivity ?? window.speakingAssist)?.getUiLanguage()
    void preference?.then((savedPreference) => {
      if (!current) return
      if (savedPreference) setPreferenceState(savedPreference)
      setReady(true)
    }).catch(() => setReady(true))
    if (!preference) setReady(true)
    const bridge = window.cockpit ?? window.captionRail ?? window.meetingActivity ?? window.speakingAssist
    const off = bridge?.on?.(IPC.M2R.UI_LANGUAGE_CHANGED, (value) => {
      if (isUiLanguagePreference(value)) setPreferenceState(value)
    })
    return () => {
      current = false
      off?.()
    }
  }, [])

  useEffect(() => {
    document.documentElement.lang = language
    document.documentElement.dir = uiLanguageDirection(language)
  }, [language])

  const setPreference = useCallback((next: UiLanguagePreference): void => {
    setPreferenceState(next)
  }, [])

  const value = useMemo<UiLanguageContextValue>(() => ({
    preference,
    language,
    locale: language,
    ready,
    setPreference,
    text: (japanese, english, values) => uiText(language, japanese, english, values)
  }), [language, preference, ready, setPreference])

  return <UiLanguageContext.Provider value={value}>{children}</UiLanguageContext.Provider>
}
