import type { Db } from '@account-hub/db'
import { pickLocale } from '@account-hub/i18n'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { sql } from 'kysely'
import type { Audit } from './audit.ts'
import { renderTooManyRequestsPage } from './oidc/pages.ts'

export type Limit = { limit: number; windowSeconds: number }

/** Limits per IP address. Projects call /token from their servers, which share the hosting IP, so it is higher. */
export const DEFAULT_LIMITS = {
  authorize: { limit: 60, windowSeconds: 600 },
  login: { limit: 30, windowSeconds: 600 },
  token: { limit: 600, windowSeconds: 600 },
  /** per project, not per address */
  api: { limit: 600, windowSeconds: 600 },
  /** access checks, per project: about one a minute for each active user */
  access: { limit: 6000, windowSeconds: 600 },
} satisfies Record<string, Limit>

export type Limits = typeof DEFAULT_LIMITS

/**
 * Counts one hit in a fixed time window, in the database (the process may restart at any time).
 * Returns how many hits the window has now and when it ends.
 */
export async function hit(db: Db, bucket: string, { windowSeconds }: Limit, now = new Date()) {
  const resetAt = new Date(now.getTime() + windowSeconds * 1000)
  // the hits update reads the old reset_at, so it must come first
  await sql`
    INSERT INTO rate_limits (bucket, hits, reset_at) VALUES (${bucket}, 1, ${resetAt})
    ON DUPLICATE KEY UPDATE
      hits = IF(reset_at <= ${now}, 1, hits + 1),
      reset_at = IF(reset_at <= ${now}, ${resetAt}, reset_at)`.execute(db)
  const row = await db.selectFrom('rate_limits').select(['hits', 'reset_at']).where('bucket', '=', bucket).executeTakeFirstOrThrow()
  return { hits: row.hits, resetAt: row.reset_at }
}

export function rateLimit(db: Db, audit: Audit, name: keyof Limits, limits: Limits): RequestHandler {
  const limit = limits[name]
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? 'unknown'
    const { hits, resetAt } = await hit(db, `${name}:${ip}`, limit)
    if (hits <= limit.limit) {
      next()
      return
    }
    if (hits === limit.limit + 1) void audit({ event: 'rate_limited', ip, details: { limit: name } })
    const retryAfter = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))
    res.status(429).setHeader('retry-after', String(retryAfter))
    if (req.accepts(['html', 'json']) === 'json' || req.method === 'POST') {
      res.json({ error: 'too_many_requests' })
      return
    }
    res.type('html').send(renderTooManyRequestsPage(pickLocale(req.get('accept-language'))))
  }
}
