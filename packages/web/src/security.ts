import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'

/** The only inline script: it sends a form that the page marks with data-autosubmit (e.g. the logout form). */
export const AUTOSUBMIT_SCRIPT = "document.querySelector('form[data-autosubmit]').submit()"

/**
 * Security headers for every response. Pages have no inline styles and no inline scripts except
 * AUTOSUBMIT_SCRIPT, which the CSP allows by its hash.
 */
export function securityHeaders(origin: string): RequestHandler {
  const secure = origin.startsWith('https://')
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${createHash('sha256').update(AUTOSUBMIT_SCRIPT).digest('base64')}'`,
    "style-src 'self'",
    "img-src 'self'",
    // forms post to the hub, which then redirects to a project, so other https targets must be allowed
    `form-action 'self' ${secure ? 'https:' : 'http: https:'}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ')
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('content-security-policy', csp)
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    // same-origin: no referrer for other sites; with no-referrer browsers would send "Origin: null" on our own form posts
    res.setHeader('referrer-policy', 'same-origin')
    res.setHeader('cross-origin-opener-policy', 'same-origin')
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()')
    res.setHeader('cache-control', 'no-store')
    if (secure) res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains')
    next()
  }
}

/**
 * Blocks form posts from other sites. Browsers send Origin (or at least Sec-Fetch-Site) with every POST;
 * a request with neither does not come from a browser page, so it cannot carry a CSRF attack.
 * "Origin: null" (sent under some referrer policies) is judged by Sec-Fetch-Site, which pages cannot change.
 */
export function sameOriginPost(origin: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const sent = req.get('origin')
    const site = req.get('sec-fetch-site')
    const ok = sent && sent !== 'null' ? sent === origin
      : site === 'same-origin' || site === 'none' || (site === undefined && sent === undefined)
    if (ok) {
      next()
      return
    }
    res.status(403).type('text/plain').send('Cross-site request blocked')
  }
}

/** CSRF token for a form: an HMAC of its purpose and the interaction id with the first cookie key. */
export const csrfToken = (keys: string[], purpose: string, id: string): string =>
  createHmac('sha256', keys[0] ?? '').update(`${purpose}:${id}`).digest('base64url')

/** Checks a token against every cookie key, so tokens survive a key rotation. */
export function checkCsrfToken(keys: string[], purpose: string, id: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length > 100) return false
  const given = Buffer.from(token)
  return keys.some((key) => {
    const expected = Buffer.from(csrfToken([key], purpose, id))
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
}
