import { randomUUID } from 'node:crypto'
import type { Db } from '@account-hub/db'
import { createLocalJWKSet, jwtVerify, SignJWT, type JSONWebKeySet } from 'jose'
import * as client from 'openid-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  Browser, freshDb, insertClient, insertUser, ISSUER, loginAs, rpConfig, startHub, startLogin,
  type TestClient, type TestHub,
} from './helpers.ts'

let db: Db
let hub: TestHub
let userId = ''
let slots: TestClient
let rozliczka: TestClient

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db, loginAs(() => userId))
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})

beforeEach(async () => {
  for (const table of ['oidc_store', 'rate_limits', 'audit_log', 'user_apps', 'users', 'apps'] as const) await db.deleteFrom(table).execute()
  userId = await insertUser(db)
  slots = await insertClient(db, 'slots')
  rozliczka = await insertClient(db, 'rozliczka')
})

/** Raw authorization request with the usual valid parameters; `over` replaces or removes (undefined) any of them. */
function authorizeUrl(c: TestClient, over: Record<string, string | undefined> = {}) {
  const params: Record<string, string | undefined> = {
    client_id: c.id, response_type: 'code', scope: 'openid', redirect_uri: c.redirectUri,
    state: 'state-1', nonce: 'nonce-1', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', ...over,
  }
  const url = new URL(`${ISSUER}/auth`)
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v)
  return url.href
}

/** A full valid login of `c`; returns the code and what is needed to exchange it. */
async function codeFor(c: TestClient, browser = new Browser(hub)) {
  const config = await rpConfig(hub, c)
  const start = await startLogin(config, c, 'openid')
  const { url } = await browser.follow(start.url)
  const callback = new URL(url)
  const code = callback.searchParams.get('code')
  if (!code) throw new Error(`no code in ${url}`)
  return { code, verifier: start.verifier, start, callback, config }
}

type Assertion = { iss?: string; sub?: string; aud?: string; jti?: string; exp?: number; iat?: number; key?: CryptoKey; kid?: string }

/** A private_key_jwt client assertion, valid unless `over` changes it. */
function assertion(c: TestClient, over: Assertion = {}) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: over.kid ?? c.kid })
    .setIssuer(over.iss ?? c.id).setSubject(over.sub ?? c.id).setAudience(over.aud ?? ISSUER)
    .setJti(over.jti ?? randomUUID()).setIssuedAt(over.iat ?? now).setExpirationTime(over.exp ?? now + 60)
    .sign(over.key ?? c.privateKey)
}

async function tokenRequest(fields: Record<string, string>, headers: Record<string, string> = {}) {
  const response = await hub.fetch(`${ISSUER}/token`, {
    method: 'POST', body: new URLSearchParams(fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  })
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

async function exchangeRaw(c: TestClient, code: string, verifier: string, over: Record<string, string> = {}, assertionOver: Assertion = {}) {
  return tokenRequest({
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: c.redirectUri,
    client_id: c.id, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: await assertion(c, assertionOver), ...over,
  })
}

describe('redirect_uri (open redirect)', () => {
  const evil = [
    'https://evil.test/auth/callback',
    'https://slots.test/auth/callback/../../evil',
    'https://slots.test/auth/callback?next=https://evil.test',
    'https://slots.test/auth/callback#x',
    'https://slots.test.evil.test/auth/callback',
    'https://slots.test@evil.test/auth/callback',
    'http://slots.test/auth/callback',
    'https://SLOTS.test/auth/callback',
    'https://slots.test/auth/callback/',
    'https://rozliczka.test/auth/callback',
    'javascript:alert(1)',
  ]
  for (const redirectUri of evil) {
    it(`never redirects to ${redirectUri}`, async () => {
      const response = await new Browser(hub).request(authorizeUrl(slots, { redirect_uri: redirectUri }))
      expect(response.status).toBe(400)
      expect(response.headers.get('location')).toBeNull()
      const page = await response.text()
      expect(page).not.toContain('<script')
      expect(page).not.toContain('evil.test/auth')
    })
  }

  it('escapes the redirect_uri in the error page', async () => {
    const response = await new Browser(hub).request(authorizeUrl(slots, { redirect_uri: 'https://x.test/"><script>alert(1)</script>' }))
    expect(response.status).toBe(400)
    expect(await response.text()).not.toMatch(/<script>alert/)
  })

  it('uses the only registered redirect_uri when the request has none', async () => {
    const { url } = await new Browser(hub).follow(authorizeUrl(slots, { redirect_uri: undefined }))
    const back = new URL(url)
    expect(back.origin + back.pathname).toBe(slots.redirectUri)
  })

  it('refuses an unknown client', async () => {
    const response = await new Browser(hub).request(authorizeUrl({ ...slots, id: 'unknown' }))
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
  })
})

describe('authorization request', () => {
  /** Errors for a known client and redirect_uri go back to the project, with the state and no code. */
  async function errorBack(over: Record<string, string | undefined>) {
    const response = await new Browser(hub).request(authorizeUrl(slots, over))
    const location = new URL(response.headers.get('location') ?? '', ISSUER)
    expect(location.origin + location.pathname).toBe(slots.redirectUri)
    // errors for implicit response types go in the fragment, the others in the query
    const params = new URLSearchParams(location.hash ? location.hash.slice(1) : location.search)
    expect(params.get('code')).toBeNull()
    expect(params.get('access_token')).toBeNull()
    expect(params.get('id_token')).toBeNull()
    expect(params.get('state')).toBe('state-1')
    expect(params.get('iss')).toBe(ISSUER)
    return params.get('error')
  }

  it('needs PKCE', async () => {
    expect(await errorBack({ code_challenge: undefined, code_challenge_method: undefined })).toBe('invalid_request')
  })

  it('does not accept the plain PKCE method', async () => {
    expect(await errorBack({ code_challenge_method: 'plain' })).toBe('invalid_request')
  })

  for (const responseType of ['token', 'id_token', 'code id_token', 'code token', 'none']) {
    it(`does not support response_type=${responseType}`, async () => {
      expect(await errorBack({ response_type: responseType })).toBe('unsupported_response_type')
    })
  }

  it('needs the openid scope', async () => {
    expect(await errorBack({ scope: 'profile' })).toBe('invalid_request')
  })

  it('does not accept request objects', async () => {
    expect(await errorBack({ request: 'eyJhbGciOiJub25lIn0.e30.' })).toBe('request_not_supported')
  })

  it('answers prompt=none without a session with login_required', async () => {
    expect(await errorBack({ prompt: 'none' })).toBe('login_required')
  })

  it('does not accept the response in the URL fragment', async () => {
    const response = await new Browser(hub).request(authorizeUrl(slots, { response_mode: 'fragment' }))
    expect(response.headers.get('location') ?? '').not.toContain('#')
  })
})

describe('code exchange', () => {
  it('works with a valid assertion (control)', async () => {
    const { code, verifier } = await codeFor(slots)
    const { status, body } = await exchangeRaw(slots, code, verifier)
    expect(status).toBe(200)
    expect(body['id_token']).toEqual(expect.any(String))
    expect(body['refresh_token']).toBeUndefined()
  })

  it('refuses a wrong PKCE verifier', async () => {
    const { code } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, client.randomPKCECodeVerifier())
    expect(body['error']).toBe('invalid_grant')
  })

  it('refuses the exchange without a PKCE verifier', async () => {
    const { code } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, '', { code_verifier: '' })
    expect(body['error']).toMatch(/invalid_grant|invalid_request/)
  })

  it('refuses another redirect_uri than the one in the login', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, verifier, { redirect_uri: 'https://slots.test/other' })
    expect(body['error']).toBe('invalid_grant')
  })

  it('refuses a code of one project used by another project', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await exchangeRaw(rozliczka, code, verifier)
    expect(body['error']).toBe('invalid_grant')
    // a failed attempt by another project does not burn the code of the right one
    expect((await exchangeRaw(slots, code, verifier)).status).toBe(200)
  })

  it('revokes the tokens when a code is used twice', async () => {
    const { code, verifier } = await codeFor(slots)
    expect((await exchangeRaw(slots, code, verifier)).status).toBe(200)
    expect((await exchangeRaw(slots, code, verifier)).body['error']).toBe('invalid_grant')
    expect(await db.selectFrom('oidc_store').select('model').where('model', '=', 'AccessToken').execute()).toEqual([])
  })

  it('refuses an unknown grant type', async () => {
    for (const grantType of ['client_credentials', 'refresh_token', 'password', 'urn:ietf:params:oauth:grant-type:device_code']) {
      const { body } = await tokenRequest({
        grant_type: grantType, client_id: slots.id, refresh_token: 'x', username: 'a', password: 'b', device_code: 'x',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: await assertion(slots),
      })
      expect(body['error'], grantType).toBe('unsupported_grant_type')
    }
  })

  it('refuses a GET request', async () => {
    const response = await hub.fetch(`${ISSUER}/token?grant_type=authorization_code`)
    expect(response.status).toBeGreaterThanOrEqual(400)
  })
})

describe('client authentication', () => {
  async function refused(over: Assertion, fields: Record<string, string> = {}) {
    const { code, verifier } = await codeFor(slots)
    const { status, body } = await exchangeRaw(slots, code, verifier, fields, over)
    expect(status).toBe(401)
    expect(body['error']).toBe('invalid_client')
  }

  it('refuses an assertion signed with another project key', async () => {
    await refused({ key: rozliczka.privateKey })
  })

  it('refuses an assertion of another project sent for this one', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, verifier, { client_assertion: await assertion(rozliczka) })
    expect(body['error']).toMatch(/invalid_client|invalid_request/)
  })

  it('refuses an assertion for another audience', async () => {
    await refused({ aud: 'https://evil.test' })
  })

  it('refuses an expired assertion', async () => {
    const past = Math.floor(Date.now() / 1000) - 600
    await refused({ iat: past - 60, exp: past })
  })

  it('refuses an assertion with sub different from the client', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, verifier, {}, { sub: 'rozliczka' })
    expect(body['error']).toMatch(/invalid_client|invalid_request/)
    expect(body['id_token']).toBeUndefined()
  })

  it('refuses an assertion used twice', async () => {
    const jti = randomUUID()
    const first = await codeFor(slots)
    expect((await exchangeRaw(slots, first.code, first.verifier, {}, { jti })).status).toBe(200)
    await refused({ jti })
  })

  it('refuses an unsigned assertion (alg none)', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${enc({ alg: 'none' })}.${enc({ iss: 'slots', sub: 'slots', aud: ISSUER, jti: randomUUID(), iat: now, exp: now + 60 })}.`
    await refused({}, { client_assertion: unsigned })
  })

  it('refuses an assertion signed with HS256 and the public key as secret', async () => {
    const jwk = (await db.selectFrom('apps').select('jwks').where('id', '=', 'slots').executeTakeFirstOrThrow()).jwks
    const now = Math.floor(Date.now() / 1000)
    const forged = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' })
      .setIssuer('slots').setSubject('slots').setAudience(ISSUER).setJti(randomUUID()).setIssuedAt(now).setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(jwk))
    await refused({}, { client_assertion: forged })
  })

  it('refuses a client secret instead of a key', async () => {
    const { code, verifier } = await codeFor(slots)
    const basic = `Basic ${Buffer.from('slots:guess').toString('base64')}`
    const { status, body } = await tokenRequest(
      { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: slots.redirectUri },
      { authorization: basic },
    )
    expect(status).toBe(401)
    expect(body['error']).toBe('invalid_client')
    const post = await tokenRequest({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: slots.redirectUri,
      client_id: 'slots', client_secret: 'guess',
    })
    expect(post.body['error']).toBe('invalid_client')
  })

  it('refuses a request without client authentication', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: slots.redirectUri, client_id: 'slots' })
    expect(body['error']).toBe('invalid_client')
  })
})

describe('ID token', () => {
  async function idToken(c: TestClient) {
    const { code, verifier } = await codeFor(c)
    const { body } = await exchangeRaw(c, code, verifier)
    return String(body['id_token'])
  }
  const jwks = async () => createLocalJWKSet(await (await hub.fetch(`${ISSUER}/.well-known/jwks.json`)).json() as JSONWebKeySet)

  it('is meant only for the project that asked for it', async () => {
    const token = await idToken(slots)
    const { payload, protectedHeader } = await jwtVerify(token, await jwks(), { issuer: ISSUER, audience: 'slots' })
    expect(protectedHeader.alg).toBe('ES256')
    expect(payload.aud).toBe('slots')
    expect(payload['azp']).toBeUndefined()
    await expect(jwtVerify(token, await jwks(), { issuer: ISSUER, audience: 'rozliczka' })).rejects.toThrow()
  })

  it('has the same sub for the same user in every project', async () => {
    const a = (await jwtVerify(await idToken(slots), await jwks())).payload.sub
    const b = (await jwtVerify(await idToken(rozliczka), await jwks())).payload.sub
    expect(a).toBe(userId)
    expect(b).toBe(userId)
  })

  it('carries the nonce of the login and the hub sends back the same state', async () => {
    const { code, verifier, start, callback } = await codeFor(slots)
    expect(callback.searchParams.get('state')).toBe(start.state)
    expect(callback.searchParams.get('iss')).toBe(ISSUER)
    const { body } = await exchangeRaw(slots, code, verifier)
    const { payload } = await jwtVerify(String(body['id_token']), await jwks())
    expect(payload['nonce']).toBe(start.nonce)
  })

  it('is rejected by a project that expects another state or nonce', async () => {
    const { callback, start, config } = await codeFor(slots)
    await expect(client.authorizationCodeGrant(config, callback, {
      pkceCodeVerifier: start.verifier, expectedState: 'other-state', expectedNonce: start.nonce,
    })).rejects.toThrow()
  })
})

describe('access token', () => {
  it('opens nothing on the hub (no userinfo, no introspection)', async () => {
    const { code, verifier } = await codeFor(slots)
    const { body } = await exchangeRaw(slots, code, verifier)
    const auth = { authorization: `Bearer ${String(body['access_token'])}` }
    for (const path of ['/me', '/userinfo', '/token/introspection', '/token/revocation', '/reg']) {
      const response = await hub.fetch(ISSUER + path, { headers: auth })
      expect(response.status, path).toBe(404)
    }
  })
})

describe('logout', () => {
  it('cannot be forced by another site (needs the form token)', async () => {
    const browser = new Browser(hub)
    await codeFor(slots, browser)
    const session = browser.cookie('__Host-hub_session')?.value
    const { response } = await browser.submit(`${ISSUER}/session/end/confirm`, { logout: 'yes' }, 'https://evil.test')
    expect(response.status).toBe(400)
    expect(browser.cookie('__Host-hub_session')?.value).toBe(session)
    // the session still works: the next login needs no new login
    const again = await codeFor(rozliczka, browser)
    expect(again.code).toEqual(expect.any(String))
  })

  it('works from the hub logout form', async () => {
    const browser = new Browser(hub)
    await codeFor(slots, browser)
    const page = await (await browser.request(`${ISSUER}/session/end`)).text()
    const form = Browser.form(page, /\/session\/end\/confirm$/)
    await browser.submit(new URL(form.action, ISSUER).href, { ...form.fields, logout: 'yes' })
    expect(browser.cookie('__Host-hub_session')).toBeUndefined()
  })
})
