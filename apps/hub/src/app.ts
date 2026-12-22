import type { Db } from '@account-hub/db'
import { sql } from 'kysely'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import type { HubConfig } from './config.ts'
import { interactionRoutes, type LoginHandler } from './interactions.ts'
import { createProvider } from './oidc/provider.ts'
import { renderErrorPage } from './oidc/pages.ts'

export type HubDeps = {
  config: HubConfig
  db: Db
  login?: LoginHandler
  log?: (message: string, error?: unknown) => void
}

export function createHubApp({ config, db, login, log = console.error }: HubDeps): Express {
  const provider = createProvider(config, db)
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

  app.use(interactionRoutes(provider, login))
  app.use(provider.callback())

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error)
      return
    }
    const name = error instanceof Error ? error.name : ''
    // the interaction cookie is missing or expired: the user should start the login again
    const status = name === 'SessionNotFound' ? 400 : 500
    if (status === 500) log('request failed', error)
    res.status(status).type('html').send(renderErrorPage(status === 400 ? 'session_expired' : 'server_error'))
  })

  return app
}
