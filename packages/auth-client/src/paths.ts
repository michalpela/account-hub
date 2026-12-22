/**
 * Accepts only a local path such as "/groups/5?tab=x" for the page after login.
 * Anything that a browser could read as another site ("//evil", "/\\evil", "https://...") becomes "/".
 */
export function safeReturnTo(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string' || value.length > 1000) return fallback
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback
  // control characters and backslashes can change how browsers read the URL
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0x5c) return fallback
  }
  const url = new URL(value, 'https://local.invalid')
  if (url.origin !== 'https://local.invalid') return fallback
  return url.pathname + url.search + url.hash
}
