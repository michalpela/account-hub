import { createHmac, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'

/** Security headers for every response. HTML pages have no inline scripts or styles, so the CSP is strict. */
export function securityHeaders(issuer: string): RequestHandler {
  const secure = issuer.startsWith('https://')
  const csp = [
    "default-src 'none'",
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
    res.setHeader('referrer-policy', 'no-referrer')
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
 */
export function sameOriginPost(issuer: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('origin')
    const site = req.get('sec-fetch-site')
    const ok = origin ? origin === issuer : site === undefined || site === 'same-origin' || site === 'none'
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
