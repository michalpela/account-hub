import { randomBytes, randomUUID } from 'node:crypto'
import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from 'express'
import { createRemoteJWKSet, customFetch, importJWK, jwtVerify, SignJWT, type JWK } from 'jose'
import * as client from 'openid-client'
import { safeReturnTo } from './paths.ts'
import { sealer } from './sealed.ts'
import { hashId, type SessionStore, type StoredSession } from './store.ts'

/** What the hub tells the project about the user who logged in. */
export type HubUser = {
  /** Hub user id, the same in every project. */
  sub: string
  name: string
  /** First name, when Google gave one. */
  givenName: string | undefined
  email: string | undefined
  emailVerified: boolean
  picture: string | undefined
  locale: string | undefined
  authTime: Date
}

export type CurrentUser = { userId: string; sub: string; authTime: Date }

export type LoginErrorKind = 'cancelled' | 'failed' | 'expired'

export type AuthClientOptions = {
  /** The hub, e.g. https://konto.pepelke.com */
  issuer: string
  /** The project id at the hub. */
  clientId: string
  /** The private key of the project (JWK JSON from `app keygen`), from the project .env. */
  clientKey: string
  /** The public address of the project; the callback is <baseUrl>/auth/callback. */
  baseUrl: string
  /** At least 32 characters, from the project .env. Encrypts the short login cookie. */
  cookieSecret: string
  sessions: SessionStore
  /** Finds or creates the local user for a hub user. Returns the local user id. */
  onLogin: (user: HubUser) => Promise<string>
  /** Deletes or anonymizes the data of a hub user whose account was deleted at the hub. */
  onDeleteUser?: (sub: string) => Promise<void>
  /** Shows a page when the login does not work. The default sends a short text. */
  onLoginError?: (req: Request, res: Response, kind: LoginErrorKind) => void
  scopes?: string[]
  /** Name of the session cookie, without the __Host- prefix. */
  cookieName?: string
  idleSeconds?: number
  absoluteSeconds?: number
  /**
   * After the local logout also show the hub logout page, and come back to <baseUrl>/ afterwards.
   * The hub must have <baseUrl>/ in the project's post_logout_redirect_uris.
   */
  hubLogout?: boolean
  /**
   * For apps that not everyone may use: asks the hub on requests of logged in users if they still have access
   * (the answer is kept for a minute). Without access the session ends. If the hub does not answer, the last
   * "yes" counts for 5 more minutes; after that logged in users get status 503.
   */
  accessCheck?: boolean | { cacheSeconds?: number; graceSeconds?: number }
  /** For tests. */
  fetch?: typeof fetch
}

const LOGIN_SECONDS = 10 * 60
const TOUCH_AFTER_MS = 60 * 1000
const ACCESS_TIMEOUT_MS = 3000
const ACCESS_RETRY_MS = 10 * 1000
const DELETION_TYPE = 'account-deletion+jwt'

/** Sets up login with the hub for an Express app. Mount `router` and `session` before your routes. */
export function createAuthClient(options: AuthClientOptions) {
  const base = new URL(options.baseUrl)
  const local = base.hostname === 'localhost' || base.hostname === '127.0.0.1'
  if (base.protocol !== 'https:' && !local) throw new Error('baseUrl must use https')
  if (options.cookieSecret.length < 32) throw new Error('cookieSecret must have at least 32 characters')
  const baseUrl = base.origin
  const issuerUrl = new URL(options.issuer)
  const localIssuer = issuerUrl.hostname === 'localhost' || issuerUrl.hostname === '127.0.0.1'
  if (issuerUrl.protocol !== 'https:' && !localIssuer) throw new Error('issuer must use https')
  const redirectUri = `${baseUrl}/auth/callback`
  const scopes = options.scopes ?? ['openid', 'profile', 'email']
  const idleMs = (options.idleSeconds ?? 7 * 24 * 3600) * 1000
  const absoluteMs = (options.absoluteSeconds ?? 30 * 24 * 3600) * 1000
  const name = options.cookieName ?? 'session'
  const sessionCookie = `__Host-${name}`
  const loginCookie = `__Host-${name}_login`
  const cookieBase = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' }
  const loginSeal = sealer(options.cookieSecret, 'login')
  const fetchImpl = options.fetch ?? fetch

  const keyJwk = JSON.parse(options.clientKey) as JWK
  if (!keyJwk.d || !keyJwk.kid) throw new Error('clientKey must be the private JWK with a kid')
  const keyPromise = importJWK(keyJwk, 'ES256') as Promise<CryptoKey>
  // a broken key fails at the first login or API call, not as an unhandled error at start
  keyPromise.catch(() => undefined)

  let configPromise: Promise<client.Configuration> | undefined
  const config = () => {
    configPromise ??= (async () => {
      const c = await client.discovery(
        issuerUrl, options.clientId, { id_token_signed_response_alg: 'ES256' },
        client.PrivateKeyJwt({ key: await keyPromise, kid: keyJwk.kid }),
        // plain http is allowed only for a hub on this computer (local development)
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- marked deprecated only as a warning; needed for http://localhost
        { [client.customFetch]: fetchImpl, ...(localIssuer && issuerUrl.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}) },
      )
      c[client.customFetch] = fetchImpl
      return c
    })().catch((error: unknown) => {
      configPromise = undefined
      throw error
    })
    return configPromise
  }
  const hubJwks = createRemoteJWKSet(new URL(`${options.issuer}/.well-known/jwks.json`), { [customFetch]: fetchImpl })

  const current = new WeakMap<Request, CurrentUser>()

  const loginError = options.onLoginError ?? ((_req: Request, res: Response, kind: LoginErrorKind) => {
    res.status(kind === 'cancelled' ? 200 : 400).type('text/plain')
      .send(kind === 'cancelled' ? 'Login cancelled.' : 'Login did not work. Please try again.')
  })

  function readCookie(req: Request, cookieName: string): string | undefined {
    for (const part of (req.get('cookie') ?? '').split(';')) {
      const eq = part.indexOf('=')
      if (eq > 0 && part.slice(0, eq).trim() === cookieName) return decodeURIComponent(part.slice(eq + 1).trim())
    }
    return undefined
  }

  /** The address that starts a login. maxAge (seconds) asks the hub for a fresh login, e.g. before deleting data. */
  async function startLogin(res: Response, { returnTo = '/', maxAge, locale }: { returnTo?: string; maxAge?: number; locale?: string } = {}) {
    const state = client.randomState()
    const nonce = client.randomNonce()
    const verifier = client.randomPKCECodeVerifier()
    const params: Record<string, string> = {
      redirect_uri: redirectUri, scope: scopes.join(' '), state, nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    }
    if (maxAge !== undefined) params['max_age'] = String(maxAge)
    if (locale) params['ui_locales'] = locale
    const sealed = await loginSeal.seal({ state, nonce, verifier, returnTo: safeReturnTo(returnTo), maxAge }, LOGIN_SECONDS)
    res.cookie(loginCookie, sealed, { ...cookieBase, maxAge: LOGIN_SECONDS * 1000 })
    res.redirect(303, client.buildAuthorizationUrl(await config(), params).href)
  }

  async function callback(req: Request, res: Response) {
    const sealed = readCookie(req, loginCookie)
    res.clearCookie(loginCookie, cookieBase)
    const pending = sealed ? await loginSeal.open(sealed) : undefined
    if (!pending) {
      loginError(req, res, 'expired')
      return
    }
    const returnTo = safeReturnTo(pending['returnTo'])
    if (req.query['error'] === 'access_denied' && req.query['state'] === pending['state']) {
      loginError(req, res, 'cancelled')
      return
    }
    let claims: client.IDToken | undefined
    let idToken: string | undefined
    try {
      const url = new URL(req.originalUrl, baseUrl)
      const tokens = await client.authorizationCodeGrant(await config(), url, {
        pkceCodeVerifier: String(pending['verifier']),
        expectedState: String(pending['state']),
        expectedNonce: String(pending['nonce']),
        ...(typeof pending['maxAge'] === 'number' ? { maxAge: pending['maxAge'] } : {}),
      })
      claims = tokens.claims()
      idToken = tokens.id_token
    } catch {
      claims = undefined
    }
    if (!claims) {
      loginError(req, res, 'failed')
      return
    }
    const authTime = new Date((claims.auth_time ?? Math.floor(Date.now() / 1000)) * 1000)
    const user: HubUser = {
      sub: claims.sub,
      name: typeof claims['name'] === 'string' ? claims['name'] : '',
      givenName: typeof claims['given_name'] === 'string' ? claims['given_name'] : undefined,
      email: typeof claims['email'] === 'string' ? claims['email'] : undefined,
      emailVerified: claims['email_verified'] === true,
      picture: typeof claims['picture'] === 'string' ? claims['picture'] : undefined,
      locale: typeof claims['locale'] === 'string' ? claims['locale'] : undefined,
      authTime,
    }
    const userId = await options.onLogin(user)
    // a new session id on every login (no session fixation)
    const old = readCookie(req, sessionCookie)
    if (old) await options.sessions.delete(hashId(old))
    const id = randomBytes(32).toString('base64url')
    const now = new Date()
    const session: StoredSession = {
      userId, sub: user.sub, authTime, createdAt: now,
      expiresAt: new Date(now.getTime() + absoluteMs), idleExpiresAt: new Date(now.getTime() + idleMs), idToken,
    }
    await options.sessions.create(hashId(id), session)
    res.cookie(sessionCookie, id, { ...cookieBase, maxAge: absoluteMs })
    res.redirect(303, returnTo)
  }

  /** Allows a post only from the project's own pages. "Origin: null" (sent under some referrer policies) is judged by Sec-Fetch-Site. */
  function sameOrigin(req: Request): boolean {
    const origin = req.get('origin')
    const site = req.get('sec-fetch-site')
    return origin && origin !== 'null' ? origin === baseUrl : site === 'same-origin' || (site === undefined && origin === undefined)
  }

  async function logout(req: Request, res: Response) {
    if (!sameOrigin(req)) {
      res.status(403).type('text/plain').send('Cross-site request blocked')
      return
    }
    const id = readCookie(req, sessionCookie)
    const ended = id ? await options.sessions.get(hashId(id)) : undefined
    if (id) await options.sessions.delete(hashId(id))
    res.clearCookie(sessionCookie, cookieBase)
    if (options.hubLogout) {
      const url = new URL(`${options.issuer}/session/end`)
      url.searchParams.set('client_id', options.clientId)
      // with the ID token the hub logs out at once; without it the hub asks first
      if (ended?.idToken) url.searchParams.set('id_token_hint', ended.idToken)
      url.searchParams.set('post_logout_redirect_uri', `${baseUrl}/`)
      res.redirect(303, url.href)
      return
    }
    res.redirect(303, '/')
  }

  /** The hub calls this when a user deletes the whole account. Body: the signed token (application/jwt). */
  async function deleteUser(req: Request, res: Response) {
    const token = typeof req.body === 'string' ? req.body.trim() : ''
    let sub: string
    let jti: string
    let exp: number
    try {
      const { payload } = await jwtVerify(token, hubJwks, {
        issuer: options.issuer, audience: options.clientId, typ: DELETION_TYPE,
        algorithms: ['ES256'], requiredClaims: ['sub', 'jti', 'exp', 'iat'], maxTokenAge: '5m',
      })
      sub = String(payload.sub)
      jti = String(payload.jti)
      exp = Number(payload.exp)
    } catch {
      res.status(401).json({ error: 'invalid_token' })
      return
    }
    if (exp * 1000 - Date.now() > 5 * 60 * 1000) {
      res.status(401).json({ error: 'invalid_token' })
      return
    }
    if (!await options.sessions.useOnce(hashId(`deletion:${jti}`), new Date(exp * 1000))) {
      res.status(401).json({ error: 'token_reused' })
      return
    }
    await options.sessions.deleteBySub(sub)
    if (options.onDeleteUser) await options.onDeleteUser(sub)
    res.status(204).end()
  }

  const router = (): Router => {
    const r = express.Router()
    r.get('/auth/login', async (req, res) => {
      const locale = typeof req.query['locale'] === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(req.query['locale']) ? req.query['locale'] : undefined
      await startLogin(res, { returnTo: safeReturnTo(req.query['return_to']), ...(locale ? { locale } : {}) })
    })
    r.get('/auth/callback', callback)
    r.post('/auth/logout', logout)
    r.post('/auth/hub/delete-user', express.text({ type: 'application/jwt', limit: '8kb' }), deleteUser)
    return r
  }

  /** Reads the session cookie; afterwards `user(req)` gives the logged in user or undefined. */
  const session = (): RequestHandler => async (req: Request, res: Response, next: NextFunction) => {
    const id = readCookie(req, sessionCookie)
    if (!id) {
      next()
      return
    }
    const idHash = hashId(id)
    const stored = await options.sessions.get(idHash)
    const now = Date.now()
    if (!stored || stored.expiresAt.getTime() <= now || stored.idleExpiresAt.getTime() <= now) {
      if (stored) await options.sessions.delete(idHash)
      res.clearCookie(sessionCookie, cookieBase)
      next()
      return
    }
    if (options.accessCheck) {
      const access = await hasAccess(stored.sub)
      if (access === 'unknown') {
        res.status(503).setHeader('retry-after', '10').type('text/plain').send('The login service does not answer. Please try again in a moment.')
        return
      }
      if (access === 'no') {
        // the next login attempt ends at the hub, which explains that the account has no access
        await options.sessions.delete(idHash)
        res.clearCookie(sessionCookie, cookieBase)
        next()
        return
      }
    }
    // write the new idle time at most once a minute
    const idleExpiresAt = new Date(Math.min(now + idleMs, stored.expiresAt.getTime()))
    if (idleExpiresAt.getTime() - stored.idleExpiresAt.getTime() > TOUCH_AFTER_MS) await options.sessions.touch(idHash, idleExpiresAt)
    current.set(req, { userId: stored.userId, sub: stored.sub, authTime: stored.authTime })
    next()
  }

  /** Sends users who are not logged in to the login, and back to this page afterwards. */
  const requireLogin = (): RequestHandler => async (req: Request, res: Response, next: NextFunction) => {
    if (current.has(req)) {
      next()
      return
    }
    if (req.method !== 'GET') {
      res.status(401).json({ error: 'login_required' })
      return
    }
    await startLogin(res, { returnTo: req.originalUrl })
  }

  /** A short token signed with the project key, for calls to the hub API (iss = sub = client id). */
  async function apiToken(audience: string): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: keyJwk.kid ?? '', typ: 'JWT' })
      .setIssuer(options.clientId).setSubject(options.clientId).setAudience(audience)
      .setJti(randomUUID()).setIssuedAt().setExpirationTime('60s')
      .sign(await keyPromise)
  }

  /** Tells the hub that a hub user has (add) or no longer has (remove) an account in this project. */
  async function member(method: 'PUT' | 'DELETE', sub: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(sub)) throw new Error('sub must be a hub user id')
    const audience = `${options.issuer}/api`
    const url = `${options.issuer}/api/apps/${encodeURIComponent(options.clientId)}/members/${sub}`
    const response = await fetchImpl(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${await apiToken(audience)}` },
    })
    if (response.status !== 204) throw new Error(`Hub answered ${String(response.status)} to ${method} member`)
  }

  const accessOptions = typeof options.accessCheck === 'object' ? options.accessCheck : {}
  const cacheMs = (accessOptions.cacheSeconds ?? 60) * 1000
  const graceMs = (accessOptions.graceSeconds ?? 300) * 1000
  /** Users with access: when the hub last said so, and when to ask again. A "no" is not kept. */
  const allowed = new Map<string, { at: number; askAfter: number }>()
  const asking = new Map<string, Promise<'yes' | 'no' | 'unknown'>>()

  async function askAccess(sub: string): Promise<'yes' | 'no' | 'unknown'> {
    const now = Date.now()
    for (const [key, entry] of allowed) if (entry.at + cacheMs + graceMs < now) allowed.delete(key)
    try {
      const url = `${options.issuer}/api/apps/${encodeURIComponent(options.clientId)}/members/${encodeURIComponent(sub)}/access`
      const response = await fetchImpl(url, {
        redirect: 'error', signal: AbortSignal.timeout(ACCESS_TIMEOUT_MS),
        headers: { authorization: `Bearer ${await apiToken(`${options.issuer}/api`)}` },
      })
      const body = response.status === 200 ? await response.json() as { access?: unknown } : {}
      if (body.access === true) {
        allowed.set(sub, { at: now, askAfter: now + cacheMs })
        return 'yes'
      }
      if (body.access === false) {
        allowed.delete(sub)
        return 'no'
      }
    } catch {
      // no answer: use the last one below
    }
    const last = allowed.get(sub)
    if (!last || last.at + cacheMs + graceMs < now) return 'unknown'
    last.askAfter = now + Math.min(ACCESS_RETRY_MS, cacheMs)
    return 'yes'
  }

  /** Asks the hub if a user may use this app; many requests at once ask only one time. */
  async function hasAccess(sub: string): Promise<'yes' | 'no' | 'unknown'> {
    const known = allowed.get(sub)
    if (known && known.askAfter > Date.now()) return 'yes'
    const running = asking.get(sub) ?? askAccess(sub).finally(() => { asking.delete(sub) })
    asking.set(sub, running)
    return running
  }

  return {
    router,
    session,
    requireLogin,
    startLogin,
    /** The logged in user of this request, after `session()`. */
    user: (req: Request): CurrentUser | undefined => current.get(req),
    members: {
      add: (sub: string) => member('PUT', sub),
      remove: (sub: string) => member('DELETE', sub),
    },
    /** Remove expired sessions; call it from a cron job or now and then. */
    cleanup: () => options.sessions.cleanup(),
  }
}

export type AuthClient = ReturnType<typeof createAuthClient>
