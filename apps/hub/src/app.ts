import type { Db } from '@account-hub/db'
import { css, cssPath } from '@account-hub/web'
import { sql } from 'kysely'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import type { HubConfig } from './config.ts'
import { createGoogleLogin, type GoogleLogin } from './google.ts'
import { interactionRoutes, type LoginHandler } from './interactions.ts'
import { googleLogin } from './login.ts'
import { createProvider } from './oidc/provider.ts'
import { pageLocale, renderErrorPage } from './oidc/pages.ts'

export type HubDeps = {
  config: HubConfig
  db: Db
  /** Google client; tests pass one that talks to a fake Google. */
  google?: GoogleLogin
  /** Replaces the Google login completely (only in tests of the OIDC flow). */
  login?: LoginHandler
  log?: (message: string, error?: unknown) => void
}

export function createHubApp({ config, db, google, login, log = console.error }: HubDeps): Express {
  const provider = createProvider(config, db)
  const viaGoogle = googleLogin({
    db, issuer: config.issuer, log,
    google: google ?? createGoogleLogin(config.google),
  })
  provider.on('server_error', (_ctx, error) => { log('oidc server_error', error) })

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // one hop: the LiteSpeed proxy on the hosting

  app.get('/health', async (_req, res) => {
    try {
      await sql`SELECT 1`.execute(db)
      res.json({ ok: true })
    } catch {
      res.status(503).json({ ok: false })
    }
  })

  app.get(cssPath, (_req, res) => {
    res.type('text/css').set('cache-control', 'public, max-age=31536000, immutable').send(css)
  })

  app.use(viaGoogle.router(provider))
  app.use(interactionRoutes(provider, login ?? viaGoogle.handler))
  app.use(provider.callback())

  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error)
      return
    }
    const name = error instanceof Error ? error.name : ''
    // the interaction cookie is missing or expired: the user should start the login again
    const status = name === 'SessionNotFound' ? 400 : 500
    if (status === 500) log('request failed', error)
    const locale = pageLocale(undefined, req.get('accept-language'))
    res.status(status).type('html').send(renderErrorPage(locale, status === 400 ? 'sessionExpired' : 'generic'))
  })

  return app
}
