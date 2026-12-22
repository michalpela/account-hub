import type { Request, Response, Router } from 'express'
import express from 'express'
import type Provider from 'oidc-provider'

/**
 * Handles the "login" prompt: it must end with provider.interactionFinished(..., { login: { accountId } }).
 * Step 8 adds Google; tests pass their own function. Without one, nobody can log in.
 */
export type LoginHandler = (req: Request, res: Response, provider: Provider, uid: string) => Promise<void>

export function interactionRoutes(provider: Provider, login: LoginHandler | undefined): Router {
  const router = express.Router()

  router.get('/interaction/:uid', async (req, res) => {
    const details = await provider.interactionDetails(req, res)
    if (details.prompt.name === 'login') {
      if (!login) {
        res.status(503).type('text/plain').send('Login is not configured')
        return
      }
      await login(req, res, provider, details.uid)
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

  return router
}
