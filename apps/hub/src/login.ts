import { createHash } from 'node:crypto'
import { claimInvites, uuidFromString, uuidToString, uuidv7, type Db } from '@account-hub/db'
import { pickLocale } from '@account-hub/i18n'
import express, { type Request, type Response, type Router } from 'express'
import type Provider from 'oidc-provider'
import * as client from 'openid-client'
import { checkCsrfToken, csrfToken, type Logger } from '@account-hub/web'
import type { Audit } from './audit.ts'
import type { GoogleLogin, GoogleProfile } from './google.ts'
import type { LoginHandler } from './interactions.ts'
import { pageLocale, renderErrorPage, renderLoginProblemPage, type LoginProblem } from './oidc/pages.ts'

const LOGIN_TTL_MS = 10 * 60 * 1000
const sha256 = (text: string) => createHash('sha256').update(text).digest()

export const googleCallbackPath = '/auth/google/callback'

type Deps = { db: Db; google: GoogleLogin; issuer: string; cookieKeys: string[]; log: Logger; audit: Audit }

/**
 * Finds the user by Google sub or creates one. A blocked account is refused: 'deleting' while its deletion
 * is in progress (a new account can be made when it is done), 'disabled' for any other block.
 */
async function upsertUser(
  db: Db, profile: GoogleProfile, locale: string,
): Promise<{ id: string; created: boolean } | { refused: 'deleting' | 'disabled' }> {
  const name = profile.name ?? profile.email.split('@')[0] ?? profile.email
  const now = new Date()
  const existing = await db.selectFrom('users').select(['id', 'disabled_at', 'deletion_requested_at'])
    .where('google_sub', '=', profile.sub).executeTakeFirst()
  if (existing) {
    if (existing.deletion_requested_at) return { refused: 'deleting' }
    if (existing.disabled_at) return { refused: 'disabled' }
    await db.updateTable('users')
      .set({ email: profile.email, name, given_name: profile.givenName ?? null, picture_url: profile.picture ?? null, last_login_at: now })
      .where('id', '=', existing.id).execute()
    return { id: uuidToString(existing.id), created: false }
  }
  const id = uuidv7()
  try {
    await db.insertInto('users').values({
      id, google_sub: profile.sub, email: profile.email, name, given_name: profile.givenName ?? null, locale,
      picture_url: profile.picture ?? null, last_login_at: now,
    }).execute()
    return { id: uuidToString(id), created: true }
  } catch (error) {
    // two first logins at the same time: the other one created the user
    if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error
    return upsertUser(db, profile, locale)
  }
}

export function googleLogin({ db, google, issuer, cookieKeys, log, audit }: Deps): { handler: LoginHandler; router: (provider: Provider) => Router } {
  const redirectUri = issuer + googleCallbackPath

  const handler: LoginHandler = async (_req, res, _provider, uid) => {
    const state = client.randomState()
    const nonce = client.randomNonce()
    const codeVerifier = client.randomPKCECodeVerifier()
    await db.insertInto('google_logins').values({
      state_hash: sha256(state), interaction_uid: uid, code_verifier: codeVerifier, nonce,
      expires_at: new Date(Date.now() + LOGIN_TTL_MS),
    }).execute()
    const url = await google.authorizationUrl({
      redirectUri, state, nonce, codeChallenge: await client.calculatePKCECodeChallenge(codeVerifier),
    })
    res.redirect(303, url.href)
  }

  const router = (provider: Provider) => {
    const r = express.Router()

    // Google sends the user here. The interaction cookie has the path /interaction/<uid>, so this route only
    // finds the login by its state and forwards the answer to the interaction route below.
    r.get(googleCallbackPath, async (req: Request, res: Response) => {
      const state = typeof req.query['state'] === 'string' ? req.query['state'] : ''
      const saved = state ? await db.selectFrom('google_logins').select('interaction_uid')
        .where('state_hash', '=', sha256(state)).where('expires_at', '>', new Date()).executeTakeFirst() : undefined
      if (!saved) {
        res.status(400).type('html').send(renderErrorPage(pageLocale(undefined, req.get('accept-language')), 'sessionExpired'))
        return
      }
      const query = new URL(req.originalUrl, issuer).search
      res.redirect(303, `/interaction/${encodeURIComponent(saved.interaction_uid)}/google${query}`)
    })

    r.get('/interaction/:uid/google', async (req: Request, res: Response) => {
      const acceptLanguage = req.get('accept-language')
      const state = typeof req.query['state'] === 'string' ? req.query['state'] : ''

      // the interaction cookie ties Google's answer to the browser that started the login (no login CSRF)
      let details
      try {
        details = await provider.interactionDetails(req, res)
      } catch {
        res.status(400).type('html').send(renderErrorPage(pageLocale(undefined, acceptLanguage), 'sessionExpired'))
        return
      }
      const locale = pageLocale(details.params['ui_locales'], acceptLanguage)
      const appId = typeof details.params['client_id'] === 'string' ? details.params['client_id'] : undefined
      const problem = (status: number, kind: LoginProblem) => {
        if (kind !== 'cancelled') void audit({ event: 'login.failed', appId, ip: req.ip, details: { reason: kind } })
        const csrf = csrfToken(cookieKeys, 'abort', details.uid)
        res.status(status).type('html').send(renderLoginProblemPage(locale, kind, details.uid, csrf))
      }

      // one-time: the row is deleted whatever happens next
      const saved = state ? await db.selectFrom('google_logins').selectAll()
        .where('state_hash', '=', sha256(state)).where('expires_at', '>', new Date()).executeTakeFirst() : undefined
      if (saved) await db.deleteFrom('google_logins').where('state_hash', '=', saved.state_hash).execute()
      if (!saved || saved.interaction_uid !== details.uid || req.params['uid'] !== details.uid) {
        problem(400, 'failed')
        return
      }
      if (typeof req.query['error'] === 'string') {
        problem(200, 'cancelled')
        return
      }

      let profile: GoogleProfile
      try {
        // openid-client takes the redirect_uri for the code exchange from this URL, so it must be the callback
        const callbackUrl = new URL(googleCallbackPath + new URL(req.originalUrl, issuer).search, issuer)
        profile = await google.finish(callbackUrl, { codeVerifier: saved.code_verifier, state, nonce: saved.nonce })
      } catch (error) {
        log.warn('google login failed', { error })
        problem(400, 'failed')
        return
      }
      if (!profile.emailVerified) {
        problem(403, 'emailNotVerified')
        return
      }
      // first login: the project's ui_locales, then the browser, then Google's locale
      const uiLocales = details.params['ui_locales']
      const userLocale = pickLocale(typeof uiLocales === 'string' ? uiLocales : undefined, acceptLanguage, profile.locale)
      const user = await upsertUser(db, profile, userLocale)
      if ('refused' in user) {
        problem(403, user.refused === 'deleting' ? 'accountDeleting' : 'accountDisabled')
        return
      }
      if (user.created) void audit({ event: 'user.created', userId: user.id, appId, ip: req.ip })
      void audit({ event: 'login.succeeded', userId: user.id, appId, ip: req.ip })
      for (const invitedTo of await claimInvites(db, uuidFromString(user.id), profile.email)) {
        void audit({ event: 'access.granted', userId: user.id, appId: invitedTo, ip: req.ip, details: { by: 'invite' } })
      }
      await provider.interactionFinished(req, res, { login: { accountId: user.id, amr: ['google'] } }, { mergeWithLastSubmission: false })
    })

    // "Back to the app": ends the login and sends the user back to the project with access_denied
    r.post('/interaction/:uid/abort', express.urlencoded({ extended: false, limit: '2kb' }), async (req: Request, res: Response) => {
      const details = await provider.interactionDetails(req, res)
      const body = req.body as Record<string, unknown> | undefined
      if (details.uid !== req.params['uid'] || !checkCsrfToken(cookieKeys, 'abort', details.uid, body?.['csrf'])) {
        res.status(403).type('text/plain').send('Invalid form')
        return
      }
      await provider.interactionFinished(req, res, {
        error: 'access_denied', error_description: 'The user cancelled the login',
      }, { mergeWithLastSubmission: false })
    })

    return r
  }

  return { handler, router }
}

