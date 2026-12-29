import type { App } from './schema.ts'

type AppText = Pick<App, 'name' | 'translations'> & { description?: string | null }

/** Content of apps.translations: a text per language for each translated field. */
export type AppTranslations = { name?: Record<string, string>; description?: Record<string, string> }

type Text = string | Record<string, string>

/** The columns of apps for a name and description, each one text for every language or a text per language. */
export function appTextColumns({ name, description }: { name: Text; description?: Text | undefined }) {
  const translations: AppTranslations = {
    ...(typeof name === 'object' ? { name } : {}), ...(typeof description === 'object' ? { description } : {}),
  }
  // the plain columns are always filled in too; the home page takes the language it needs from translations
  const plain = (text: Text) => (typeof text === 'object' ? text['pl'] ?? '' : text)
  return {
    name: plain(name),
    description: description === undefined ? null : plain(description),
    translations: Object.keys(translations).length ? JSON.stringify(translations) : null,
  }
}

/** Puts the name and description of each app in the given language and sorts the apps by that name. */
export function localizeApps<T extends AppText>(apps: T[], locale: string): T[] {
  return apps.map((app) => {
    if (!app.translations) return app
    const { name, description } = JSON.parse(app.translations) as AppTranslations
    return { ...app, name: name?.[locale] ?? app.name, ...(description?.[locale] ? { description: description[locale] } : {}) }
  }).sort((a, b) => a.name.localeCompare(b.name, locale))
}
