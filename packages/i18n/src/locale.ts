export const LOCALES = ['pl', 'en'] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'en'

export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value)

/** Reads tags from an Accept-Language header or a ui_locales value, best first. */
export function parseLanguageList(text: string): string[] {
  return text.split(/[,\s]+/)
    .map((part, index) => {
      const [tag = '', ...params] = part.split(';')
      const q = Number(/^q=([0-9.]+)$/.exec(params.find((p) => p.trim().startsWith('q=')) ?? '')?.[1] ?? 1)
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index }
    })
    .filter((x) => x.tag && x.tag !== '*' && x.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((x) => x.tag)
}

/**
 * Picks the first supported language from the sources, in order. Each source can be a single tag
 * ('pl-PL') or a list (an Accept-Language header). Falls back to English.
 */
export function pickLocale(...sources: (string | null | undefined)[]): Locale {
  for (const source of sources) {
    if (!source) continue
    for (const tag of parseLanguageList(source)) {
      const language = tag.split('-')[0]?.toLowerCase()
      if (isLocale(language)) return language
    }
  }
  return DEFAULT_LOCALE
}
