import i18next, { type TFunction } from 'i18next'
import { LOCALES, type Locale } from './locale.ts'
import { en } from './messages/en.ts'
import { pl } from './messages/pl.ts'
import type { MessageKey } from './types.ts'

export const resources = { en, pl } as const

const instance = i18next.createInstance()
void instance.init({
  resources: { en: { translation: en }, pl: { translation: pl } },
  supportedLngs: LOCALES,
  fallbackLng: 'en',
  initAsync: false,
  returnNull: false,
  returnEmptyString: false,
  // templates escape every value they insert, so text from t() is plain text
  interpolation: { escapeValue: false },
})

export type Translate = (key: MessageKey, values?: Record<string, string | number>) => string

const cache = new Map<Locale, Translate>()

export function translator(locale: Locale): Translate {
  let t = cache.get(locale)
  if (!t) {
    const fixed: TFunction = instance.getFixedT(locale)
    t = (key, values) => fixed(key, values ?? {})
    cache.set(locale, t)
  }
  return t
}
