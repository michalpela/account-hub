type Tree = { readonly [key: string]: string | Tree }

const PLURAL = /_(zero|one|two|few|many|other)$/

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === 'string') out.set(prefix + key, value)
    else for (const [k, v] of flatten(value, `${prefix}${key}.`)) out.set(k, v)
  }
  return out
}

const placeholders = (text: string) => [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort()

/**
 * Compares every language with the reference one and returns the problems: missing or extra keys,
 * different {{placeholders}}, missing or unneeded plural forms (from Intl.PluralRules), empty texts.
 */
export function checkMessages(all: Record<string, Tree>, reference: string): string[] {
  const problems: string[] = []
  const base = all[reference]
  if (!base) return [`missing reference language ${reference}`]

  const group = (locale: string, tree: Tree) => {
    const byBase = new Map<string, Map<string, string>>()
    for (const [key, text] of flatten(tree)) {
      const plural = PLURAL.exec(key)
      const baseKey = plural ? key.slice(0, plural.index) : key
      const forms = byBase.get(baseKey) ?? new Map<string, string>()
      forms.set(plural?.[1] ?? '', text)
      byBase.set(baseKey, forms)
      if (!text.trim()) problems.push(`${locale}: ${key} is empty`)
    }
    return byBase
  }

  const ref = group(reference, base)
  for (const [locale, tree] of Object.entries(all)) {
    const own = locale === reference ? ref : group(locale, tree)
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories as string[]
    for (const key of ref.keys()) if (!own.has(key)) problems.push(`${locale}: missing ${key}`)
    for (const [key, forms] of own) {
      const refForms = ref.get(key)
      if (!refForms) {
        problems.push(`${locale}: extra ${key}`)
        continue
      }
      const isPlural = [...refForms.keys()].some(Boolean)
      if (isPlural) {
        for (const c of categories) if (!forms.has(c)) problems.push(`${locale}: ${key} needs the "${c}" form`)
        for (const f of forms.keys()) if (!categories.includes(f)) problems.push(`${locale}: ${key} has an unused "${f || 'plain'}" form`)
      } else if (forms.size !== 1 || !forms.has('')) {
        problems.push(`${locale}: ${key} must not have plural forms`)
      }
      const expected = placeholders([...refForms.values()][0] ?? '').join(',')
      for (const [form, text] of forms) {
        if (placeholders(text).join(',') !== expected) {
          problems.push(`${locale}: ${key}${form ? `_${form}` : ''} must use the placeholders {{${expected}}}`)
        }
      }
    }
  }
  return problems
}
