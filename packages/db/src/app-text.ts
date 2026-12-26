import type { App } from './schema.ts'

type AppText = Pick<App, 'name' | 'translations'> & { description?: string | null }

/** Content of apps.translations: a text per language for each translated field. */
export type AppTranslations = { name?: Record<string, string>; description?: Record<string, string> }

/** Puts the name and description of each app in the given language and sorts the apps by that name. */
export function localizeApps<T extends AppText>(apps: T[], locale: string): T[] {
  return apps.map((app) => {
    if (!app.translations) return app
    const { name, description } = JSON.parse(app.translations) as AppTranslations
    return { ...app, name: name?.[locale] ?? app.name, ...(description?.[locale] ? { description: description[locale] } : {}) }
  }).sort((a, b) => a.name.localeCompare(b.name, locale))
}
