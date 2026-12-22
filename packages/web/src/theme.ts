import { AsyncLocalStorage } from 'node:async_hooks'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { html, type SafeHtml } from './html.ts'

/** A theme the user picked with the theme button; without a pick the pages follow the system. */
export type Theme = 'light' | 'dark'

const COOKIE = 'theme'
const store = new AsyncLocalStorage<Theme | undefined>()

const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark'

function themeOf(req: Request): Theme | undefined {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const [name, value] = part.trim().split('=')
    if (name === COOKIE && isTheme(value)) return value
  }
  return undefined
}

/** Remembers the theme of the request for page(), also in code that oidc-provider runs. */
export function themeContext(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    store.run(themeOf(req), next)
  }
}

/** The theme picked by the user making the current request, if any. */
export const currentTheme = (): Theme | undefined => store.getStore()

/**
 * POST /theme: saves the picked theme in a cookie and goes back to the page the form was on.
 * The cookie is set for the whole site domain (e.g. pepelke.com), so the account pages and the
 * projects on subdomains can follow it. It holds no personal data.
 */
export function themeRoute(siteUrl: string): RequestHandler {
  const site = new URL(siteUrl)
  const local = site.hostname === 'localhost' || site.hostname === '127.0.0.1'
  return (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined
    const theme = body?.['theme']
    let back = '/'
    try {
      const from = new URL(req.get('referer') ?? '', site)
      if (from.origin === site.origin) back = from.pathname + from.search
    } catch {
      // a broken referer: go home
    }
    if (isTheme(theme)) {
      res.cookie(COOKIE, theme, {
        path: '/', maxAge: 365 * 24 * 3600 * 1000, sameSite: 'lax', httpOnly: true,
        secure: site.protocol === 'https:', ...(local ? {} : { domain: site.hostname }),
      })
    }
    res.redirect(303, back)
  }
}

const sun = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`
const moon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`

/**
 * The theme button. Both buttons are in the page; the stylesheet shows the one that switches away
 * from the current theme, so it works without JavaScript and also when the page follows the system.
 */
export const themeButton = (labels: { toDark: string; toLight: string }): SafeHtml => html`<form method="post" action="/theme" class="theme">
<button type="submit" name="theme" value="dark" class="to-dark" aria-label="${labels.toDark}" title="${labels.toDark}">${moon}</button>
<button type="submit" name="theme" value="light" class="to-light" aria-label="${labels.toLight}" title="${labels.toLight}">${sun}</button>
</form>`
