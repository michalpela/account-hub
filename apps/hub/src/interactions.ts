import { uuidFromString, type Db } from '@account-hub/db'
import { checkCsrfToken, csrfToken } from '@account-hub/web'
import type { Request, Response, Router } from 'express'
import express from 'express'
import type Provider from 'oidc-provider'
import type { Audit } from './audit.ts'
import { deleteSessionByUid } from './oidc/adapter.ts'
import { pageLocale, renderNoAccessPage } from './oidc/pages.ts'

/**
 * Handles the "login" prompt: it must end with provider.interactionFinished(..., { login: { accountId } }).
 * In production this is the Google login; tests of the OIDC flow pass their own function.
 */
export type LoginHandler = (req: Request, res: Response, provider: Provider, uid: string) => Promise<void>

type Deps = { db: Db; audit: Audit; cookieKeys: string[]; homeUrl?: string | undefined }

export function interactionRoutes(provider: Provider, login: LoginHandler, { db, audit, cookieKeys, homeUrl }: Deps): Router {
  const router = express.Router()

  router.get('/interaction/:uid', async (req, res) => {
    const details = await provider.interactionDetails(req, res)
    if (details.prompt.name === 'login') {
      await login(req, res, provider, details.uid)
      return
    }
    if (details.prompt.name === 'access') {
      const userId = details.session?.accountId
      if (!userId) throw new Error('Access check without a session')
      const appId = typeof details.params['client_id'] === 'string' ? details.params['client_id'] : undefined
      void audit({ event: 'access.refused', userId, appId, ip: req.ip })
      const user = await db.selectFrom('users').select(['email', 'locale']).where('id', '=', uuidFromString(userId)).executeTakeFirst()
      const locale = pageLocale(details.params['ui_locales'] ?? user?.locale, req.get('accept-language'))
      res.status(403).type('html')
        .send(renderNoAccessPage(locale, user?.email ?? '', details.uid, csrfToken(cookieKeys, 'switch', details.uid), homeUrl))
      return
    }
    if (details.prompt.name === 'consent') {
      // all clients are our own projects, so consent is given automatically for the scopes the client may use
      const { Grant } = provider
      const accountId = details.session?.accountId
      const clientId = details.params['client_id']
      if (!accountId || typeof clientId !== 'string') throw new Error('Consent without a session or client')
      const grant = (details.grantId ? await Grant.find(details.grantId) : undefined) ?? new Grant({ accountId, clientId })
      const missing = details.prompt.details['missingOIDCScope']
      if (Array.isArray(missing)) grant.addOIDCScope(missing.join(' '))
      const missingClaims = details.prompt.details['missingOIDCClaims']
      if (Array.isArray(missingClaims)) grant.addOIDCClaims(missingClaims as string[])
      const grantId = await grant.save()
      await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true })
      return
    }
    throw new Error(`Unsupported prompt: ${details.prompt.name}`)
  })

  // "Use another account": ends the hub login and starts the same authorization request again
  router.post('/interaction/:uid/switch', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const details = await provider.interactionDetails(req, res)
    const body = req.body as Record<string, unknown> | undefined
    if (details.uid !== req.params['uid'] || details.prompt.name !== 'access'
      || !checkCsrfToken(cookieKeys, 'switch', details.uid, body?.['csrf'])) {
      res.status(403).type('text/plain').send('Invalid form')
      return
    }
    if (details.session?.uid) await deleteSessionByUid(db, details.session.uid)
    const query = new URLSearchParams()
    for (const [name, value] of Object.entries(details.params)) {
      if (typeof value === 'string' || typeof value === 'number') query.set(name, String(value))
    }
    res.redirect(303, `/auth?${query.toString()}`)
  })

  return router
}
