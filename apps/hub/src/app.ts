import type { Db } from '@account-hub/db'
import { BUILD_ID, brandRoutes, createLogger, css, cssPath, floodLimit, sameOriginPost, securityHeaders, themeContext, type Logger } from '@account-hub/web'
import { sql } from 'kysely'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import { createAudit } from './audit.ts'
import type { HubConfig } from './config.ts'
import { createGoogleLogin, type GoogleLogin } from './google.ts'
import { interactionRoutes, type LoginHandler } from './interactions.ts'
import { googleCallbackPath, googleLogin } from './login.ts'
import { membersApi } from './members.ts'
import { pageLocale, renderErrorPage, renderTooManyRequestsPage } from './oidc/pages.ts'
import { createProvider } from './oidc/provider.ts'
import { DEFAULT_LIMITS, rateLimit, type Limits } from './rate-limit.ts'

export type HubDeps = {
  config: HubConfig
  db: Db
  /** Google client; tests pass one that talks to a fake Google. */
  google?: GoogleLogin
  /** Replaces the Google login completely (only in tests of the OIDC flow). */
  login?: LoginHandler
  log?: Logger
  limits?: Limits
  /** Requests per IP address per minute, on top of the limits above (tests set it lower). */
  floodLimit?: number
}

export function createHubApp({ config, db, google, login, log = createLogger(), limits = DEFAULT_LIMITS, floodLimit: perMinute = 300 }: HubDeps): Express {
  const audit = createAudit(db, log)
  const provider = createProvider(config, db)
  provider.on('server_error', (_ctx, error) => { log.error('oidc server error', error) })
  provider.on('grant.success', (ctx) => {
    const code = ctx.oidc.entities.AuthorizationCode
    void audit({ event: 'token.issued', userId: code?.accountId, appId: ctx.oidc.client?.clientId, ip: ctx.ip })
  })
  provider.on('grant.error', (ctx, error) => {
    const oidc = ctx.oidc as typeof ctx.oidc | undefined
    void audit({
      event: 'token.failed', appId: oidc?.client?.clientId, ip: ctx.ip,
      details: { error: (error as { error?: string }).error ?? 'unknown' },
    })
  })
  provider.on('end_session.success', (ctx) => {
    void audit({ event: 'logout', userId: ctx.oidc.session?.accountId, ip: ctx.ip })
  })

  const viaGoogle = googleLogin({
    db, issuer: config.issuer, cookieKeys: config.cookieKeys, log, audit,
    google: google ?? createGoogleLogin(config.google),
  })
  const limit = (name: keyof Limits) => rateLimit(db, audit, name, limits)

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // one hop: the LiteSpeed proxy on the hosting
  app.use(securityHeaders(config.issuer))
  app.use(floodLimit((req, res) => {
    if (req.accepts(['html', 'json']) === 'json' || req.method === 'POST') res.json({ error: 'too_many_requests' })
    else res.type('html').send(renderTooManyRequestsPage(pageLocale(req.query['ui_locales'], req.get('accept-language'))))
  }, perMinute))
  // the theme picked on pepelke.com (a cookie for the whole domain) is used on the account pages too
  app.use(themeContext())

  // people who open konto.pepelke.com by hand land on the home page instead of an error
  app.get('/', (_req, res, next) => {
    if (config.homeUrl) res.redirect(302, `${config.homeUrl}/`)
    else next()
  })

  app.get('/health', async (_req, res) => {
    try {
      await sql`SELECT 1`.execute(db)
      res.json({ ok: true, build: BUILD_ID })
    } catch {
      res.status(503).json({ ok: false })
    }
  })

  app.get(cssPath, (_req, res) => {
    res.type('text/css').set('cache-control', 'public, max-age=31536000, immutable').send(css)
  })
  for (const route of brandRoutes()) app.get(route.path, route.handler)

  app.get('/auth', limit('authorize'))
  app.post('/token', limit('token'))
  app.get(googleCallbackPath, limit('login'))
  app.get('/interaction/:uid', limit('login'))
  app.post('/interaction/*rest', sameOriginPost(config.issuer))

  app.use(membersApi({ db, issuer: config.issuer, audit, limit: limits.api, accessLimit: limits.access }))
  app.use(viaGoogle.router(provider))
  app.use(interactionRoutes(provider, login ?? viaGoogle.handler, {
    db, audit, cookieKeys: config.cookieKeys, homeUrl: config.homeUrl,
  }))
  app.use(provider.callback())

  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error)
      return
    }
    const name = error instanceof Error ? error.name : ''
    // the interaction cookie is missing or expired: the user should start the login again
    const status = name === 'SessionNotFound' ? 400 : 500
    if (status === 500) log.error('request failed', error, { method: req.method, path: req.path })
    const locale = pageLocale(undefined, req.get('accept-language'))
    res.status(status).type('html').send(renderErrorPage(locale, status === 400 ? 'sessionExpired' : 'generic'))
  })

  return app
}
