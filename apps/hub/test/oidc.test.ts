import { createHash } from 'node:crypto'
import type { Db } from '@account-hub/db'
import * as client from 'openid-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  Browser, freshDb, insertClient, insertUser, ISSUER, loginAs, rpConfig, startHub, startLogin,
  type TestClient, type TestHub,
} from './helpers.ts'

let db: Db
let hub: TestHub
let userId = ''
let logins = 0

beforeAll(async () => {
  db = await freshDb()
  const asUser = loginAs(() => userId)
  hub = await startHub(db, async (req, res, provider, uid) => {
    logins++
    await asUser(req, res, provider, uid)
  })
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})

beforeEach(async () => {
  for (const table of ['oidc_store', 'user_apps', 'users', 'apps'] as const) await db.deleteFrom(table).execute()
  userId = await insertUser(db)
})

async function login(c: TestClient, scope?: string) {
  const config = await rpConfig(hub, c)
  const start = await startLogin(config, c, scope)
  const browser = new Browser(hub)
  const { url } = await browser.follow(start.url)
  return { config, start, browser, callback: new URL(url) }
}

const exchange = (config: client.Configuration, callback: URL, start: Awaited<ReturnType<typeof startLogin>>) =>
  client.authorizationCodeGrant(config, callback, {
    pkceCodeVerifier: start.verifier, expectedState: start.state, expectedNonce: start.nonce,
  })

describe('discovery', () => {
  it('offers only the code flow with PKCE, private_key_jwt and ES256', async () => {
    const meta = await (await hub.fetch(`${ISSUER}/.well-known/openid-configuration`)).json() as Record<string, unknown>
    expect(meta['issuer']).toBe(ISSUER)
    expect(meta['response_types_supported']).toEqual(['code'])
    expect(meta['grant_types_supported']).toEqual(['authorization_code'])
    expect(meta['token_endpoint_auth_methods_supported']).toEqual(['private_key_jwt'])
    expect(meta['token_endpoint_auth_signing_alg_values_supported']).toEqual(['ES256'])
    expect(meta['id_token_signing_alg_values_supported']).toEqual(['ES256'])
    expect(meta['code_challenge_methods_supported']).toEqual(['S256'])
    expect(meta['scopes_supported']).toEqual(['openid', 'profile', 'email'])
    expect(meta['jwks_uri']).toBe(`${ISSUER}/.well-known/jwks.json`)
  })

  it('does not offer endpoints and features that the hub does not use', async () => {
    const meta = await (await hub.fetch(`${ISSUER}/.well-known/openid-configuration`)).json() as Record<string, unknown>
    for (const key of [
      'userinfo_endpoint', 'pushed_authorization_request_endpoint', 'introspection_endpoint', 'revocation_endpoint',
      'registration_endpoint', 'dpop_signing_alg_values_supported', 'request_object_signing_alg_values_supported',
    ]) {
      expect(meta, key).not.toHaveProperty(key)
    }
    expect(meta['claims_parameter_supported']).toBe(false)
  })

  it('publishes only public keys', async () => {
    const jwks = await (await hub.fetch(`${ISSUER}/.well-known/jwks.json`)).json() as { keys: Record<string, unknown>[] }
    expect(jwks.keys).toHaveLength(1)
    expect(jwks.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' })
    expect(jwks.keys[0]).not.toHaveProperty('d')
    expect(jwks.keys[0]?.['kid']).toBe(hub.config.signingKeys.keys[0]?.kid)
  })
})

describe('login flow', () => {
  it('gives the project a signed ID token with the hub user id and profile', async () => {
    const c = await insertClient(db)
    const { config, start, callback } = await login(c)
    expect(callback.origin + callback.pathname).toBe(c.redirectUri)
    expect(callback.searchParams.get('iss')).toBe(ISSUER)
    const claims = (await exchange(config, callback, start)).claims()
    expect(claims).toMatchObject({
      iss: ISSUER, aud: c.id, sub: userId, name: 'Ala Kowalska', locale: 'pl',
      email: 'ala@example.com', email_verified: true,
    })
    expect((claims?.exp ?? 0) - (claims?.iat ?? 0)).toBe(300)
  })

  it('gives profile claims without email when the project asks only for profile', async () => {
    const c = await insertClient(db)
    const { config, start, callback } = await login(c, 'openid profile')
    const claims = (await exchange(config, callback, start)).claims()
    expect(claims).toMatchObject({ sub: userId, name: 'Ala Kowalska' })
    expect(claims).not.toHaveProperty('email')
  })

  it('refuses email to a project that may not ask for it', async () => {
    const c = await insertClient(db, 'slots', 'openid profile')
    const { callback } = await login(c, 'openid profile email')
    expect(callback.origin + callback.pathname).toBe(c.redirectUri)
    expect(callback.searchParams.get('error')).toBe('invalid_scope')
    expect(callback.searchParams.has('code')).toBe(false)
  })

  it('skips the login on the second project when the hub session exists', async () => {
    const a = await insertClient(db, 'slots')
    const b = await insertClient(db, 'rozliczka')
    const first = await login(a)
    await exchange(first.config, first.callback, first.start)
    logins = 0

    const config = await rpConfig(hub, b)
    const start = await startLogin(config, b)
    const { url } = await first.browser.follow(start.url)
    const claims = (await exchange(config, new URL(url), start)).claims()
    expect(claims).toMatchObject({ aud: 'rozliczka', sub: userId })
    expect(logins).toBe(0)
  })

  it('accepts a code only once', async () => {
    const c = await insertClient(db)
    const { config, start, callback } = await login(c)
    await exchange(config, callback, start)
    await expect(exchange(config, callback, start)).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('does not send the user to a disabled project', async () => {
    const c = await insertClient(db)
    const config = await rpConfig(hub, c)
    await db.updateTable('apps').set({ disabled_at: new Date() }).execute()
    const start = await startLogin(config, c)
    const { url, response } = await new Browser(hub).follow(start.url)
    expect(url.startsWith(ISSUER)).toBe(true)
    expect(response.status).toBe(400)
  })
})

describe('cookies and storage', () => {
  it('uses a __Host- session cookie that is Secure, HttpOnly and SameSite=Lax', async () => {
    const c = await insertClient(db)
    const { browser } = await login(c)
    const session = browser.cookies.get('__Host-hub_session')
    expect(session).toBeDefined()
    expect(session?.attributes).toMatch(/(^|; )secure(;|$)/i)
    expect(session?.attributes).toMatch(/(^|; )httponly(;|$)/i)
    expect(session?.attributes).toMatch(/samesite=lax/i)
    expect(session?.attributes).toMatch(/path=\//i)
    expect(session?.attributes).not.toMatch(/domain=/i)
  })

  it('stores codes and sessions only as hashes', async () => {
    const c = await insertClient(db)
    const { browser, callback } = await login(c)
    const code = callback.searchParams.get('code') ?? ''
    const sessionId = browser.cookies.get('__Host-hub_session')?.value ?? ''
    expect(code).not.toBe('')
    expect(sessionId).not.toBe('')

    const rows = await db.selectFrom('oidc_store').selectAll().execute()
    for (const row of rows) {
      expect(row.payload).not.toContain(code)
      expect(row.id_hash.toString('hex')).not.toContain(Buffer.from(code).toString('hex'))
    }
    const hash = (text: string) => createHash('sha256').update(text).digest()
    const models = (h: Buffer) => rows.filter((r) => r.id_hash.equals(h)).map((r) => r.model)
    expect(models(hash(code))).toEqual(['AuthorizationCode'])
    expect(models(hash(sessionId))).toEqual(['Session'])
    const sessionRow = rows.find((r) => r.model === 'Session')
    expect(sessionRow?.payload).not.toContain(sessionId)
  })
})

describe('other endpoints', () => {
  it('reports health', async () => {
    const response = await hub.fetch(`${ISSUER}/health`)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('refuses to log in when no login method is configured', async () => {
    const plain = await startHub(db)
    try {
      const c = await insertClient(db)
      const config = await rpConfig(plain, c)
      const start = await startLogin(config, c)
      const { response } = await new Browser(plain).follow(start.url)
      expect(response.status).toBe(503)
    } finally {
      await plain.close()
    }
  })
})
