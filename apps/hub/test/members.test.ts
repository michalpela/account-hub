import { randomUUID } from 'node:crypto'
import { createAuthClient, memoryStore } from '@account-hub/auth-client'
import { uuidFromString, type Db } from '@account-hub/db'
import { importJWK, SignJWT, type JWK } from 'jose'
import * as client from 'openid-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../src/apps.ts'
import {
  Browser, eventually, freshDb, insertUser, ISSUER, loginAs, rpConfig, startHub, startLogin, type TestClient, type TestHub,
} from './helpers.ts'

type KeyedApp = TestClient & { privateJwk: JWK }

let db: Db
let hub: TestHub
let userId = ''
let slots: KeyedApp
let rozliczka: KeyedApp

async function addApp(id: string): Promise<KeyedApp> {
  const { privateJwk, publicJwk } = await generateAppKey(id)
  const redirectUri = `https://${id}.test/auth/callback`
  await saveApp(db, parseAppSpec(JSON.stringify({ id, name: id, url: `https://${id}.test/`, redirect_uris: [redirectUri], jwks: { keys: [publicJwk] }, listed: false })))
  return { id, redirectUri, kid: String(privateJwk.kid), privateKey: await importJWK(privateJwk, 'ES256') as CryptoKey, privateJwk }
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db, loginAs(() => userId), {
    authorize: { limit: 1000, windowSeconds: 600 }, login: { limit: 1000, windowSeconds: 600 },
    token: { limit: 1000, windowSeconds: 600 }, api: { limit: 20, windowSeconds: 600 }, access: { limit: 5, windowSeconds: 600 },
  })
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  for (const table of ['oidc_store', 'rate_limits', 'audit_log', 'api_replay', 'app_logins', 'user_apps', 'users', 'apps'] as const) {
    await db.deleteFrom(table).execute()
  }
  userId = await insertUser(db)
  slots = await addApp('slots')
  rozliczka = await addApp('rozliczka')
})

/** A full login of the user to the project (code exchange included). */
async function loginTo(c: TestClient, browser = new Browser(hub)) {
  const config = await rpConfig(hub, c)
  const start = await startLogin(config, c, 'openid')
  const { url } = await browser.follow(start.url)
  await client.authorizationCodeGrant(config, new URL(url), { pkceCodeVerifier: start.verifier, expectedState: start.state, expectedNonce: start.nonce })
  return browser
}

const authClient = (c: KeyedApp) => createAuthClient({
  issuer: ISSUER, clientId: c.id, clientKey: JSON.stringify(c.privateJwk), baseUrl: `https://${c.id}.test`,
  cookieSecret: 'x'.repeat(32), sessions: memoryStore(), onLogin: () => Promise.resolve(''), fetch: hub.fetch,
})

type Claims = { iss?: string; sub?: string; aud?: string; jti?: string | null; exp?: number; iat?: number; typ?: string; key?: CryptoKey; kid?: string }

async function apiToken(c: KeyedApp, over: Claims = {}) {
  const now = Math.floor(Date.now() / 1000)
  const jwt = new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: over.kid ?? c.kid, typ: over.typ ?? 'JWT' })
    .setIssuer(over.iss ?? c.id).setSubject(over.sub ?? c.id).setAudience(over.aud ?? `${ISSUER}/api`)
    .setIssuedAt(over.iat ?? now).setExpirationTime(over.exp ?? now + 60)
  if (over.jti !== null) jwt.setJti(over.jti ?? randomUUID())
  return jwt.sign(over.key ?? c.privateKey)
}

const call = (method: 'PUT' | 'DELETE', appPath: string, user: string, token?: string) =>
  hub.fetch(`${ISSUER}/api/apps/${appPath}/members/${user}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} })

const members = async () => (await db.selectFrom('user_apps').select('app_id').where('user_id', '=', uuidFromString(userId)).execute()).map((r) => r.app_id)

describe('members API', () => {
  it('lets a project add and remove a user who logged in to it', async () => {
    await loginTo(slots)
    const auth = authClient(slots)
    await auth.members.add(userId)
    await auth.members.add(userId) // the same call again changes nothing
    expect(await members()).toEqual(['slots'])
    await auth.members.remove(userId)
    await auth.members.remove(userId)
    expect(await members()).toEqual([])
    const events = await eventually(async () => {
      const rows = await db.selectFrom('audit_log').select('event').where('event', 'like', 'member.%').execute()
      expect(rows).toHaveLength(2)
      return rows.map((r) => r.event).sort()
    })
    expect(events).toEqual(['member.added', 'member.removed'])
  })

  it('remembers the login to each project at the code exchange, also with single sign-on', async () => {
    const browser = await loginTo(slots)
    await loginTo(rozliczka, browser)
    const rows = await db.selectFrom('app_logins').select('app_id').where('user_id', '=', uuidFromString(userId)).orderBy('app_id').execute()
    expect(rows.map((r) => r.app_id)).toEqual(['rozliczka', 'slots'])
  })

  it('refuses to add a user who never logged in to the project', async () => {
    await loginTo(rozliczka)
    await expect(authClient(slots).members.add(userId)).rejects.toThrow('403')
    expect(await members()).toEqual([])
  })

  it('does not let a project change the members of another project', async () => {
    await loginTo(rozliczka)
    const res = await call('PUT', 'rozliczka', userId, await apiToken(slots))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'wrong_app' })
    // claiming to be the other project does not help: the key does not match
    expect((await call('PUT', 'rozliczka', userId, await apiToken(slots, { iss: 'rozliczka', sub: 'rozliczka' }))).status).toBe(401)
    expect(await members()).toEqual([])
  })

  it('refuses a token used twice', async () => {
    await loginTo(slots)
    const token = await apiToken(slots)
    expect((await call('PUT', 'slots', userId, token)).status).toBe(204)
    const again = await call('DELETE', 'slots', userId, token)
    expect(again.status).toBe(401)
    expect(await again.json()).toEqual({ error: 'token_reused' })
    expect(await members()).toEqual(['slots'])
  })

  for (const [what, over] of [
    ['for the token endpoint', { aud: `${ISSUER}/token` }],
    ['for the hub itself', { aud: ISSUER }],
    ['that lives too long', { exp: Math.floor(Date.now() / 1000) + 3600 }],
    ['that expired', { iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 300 }],
    ['issued long ago', { iat: Math.floor(Date.now() / 1000) - 600 }],
    ['without jti', { jti: null }],
    ['of another type', { typ: 'account-deletion+jwt' }],
    ['with sub other than the project', { sub: 'rozliczka' }],
  ] as const) {
    it(`refuses a token ${what}`, async () => {
      await loginTo(slots)
      const res = await call('PUT', 'slots', userId, await apiToken(slots, over))
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toContain('Bearer')
      expect(await members()).toEqual([])
    })
  }

  it('refuses unsigned tokens, HS256 tokens and missing tokens', async () => {
    await loginTo(slots)
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const body = { iss: 'slots', sub: 'slots', aud: `${ISSUER}/api`, jti: randomUUID(), iat: now, exp: now + 60 }
    const jwks = (await db.selectFrom('apps').select('jwks').where('id', '=', 'slots').executeTakeFirstOrThrow()).jwks
    const hs = await new SignJWT(body).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode(jwks))
    for (const token of [`${enc({ alg: 'none' })}.${enc(body)}.`, hs, undefined, 'abc']) {
      expect((await call('PUT', 'slots', userId, token)).status).toBe(401)
    }
  })

  it('does not accept the API token as a client assertion at the token endpoint', async () => {
    const config = await rpConfig(hub, slots)
    const start = await startLogin(config, slots, 'openid')
    const { url } = await new Browser(hub).follow(start.url)
    const res = await hub.fetch(`${ISSUER}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: new URL(url).searchParams.get('code') ?? '', code_verifier: start.verifier,
        redirect_uri: slots.redirectUri, client_id: 'slots',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: await apiToken(slots),
      }).toString(),
    })
    expect((await res.json() as { error: string }).error).toBe('invalid_client')
  })

  it('refuses a disabled project', async () => {
    await loginTo(slots)
    await db.updateTable('apps').set({ disabled_at: new Date() }).where('id', '=', 'slots').execute()
    expect((await call('PUT', 'slots', userId, await apiToken(slots))).status).toBe(401)
  })

  it('refuses an app without login', async () => {
    await loginTo(slots)
    await db.updateTable('apps').set({ login: false }).where('id', '=', 'slots').execute()
    expect((await call('PUT', 'slots', userId, await apiToken(slots))).status).toBe(401)
    expect(await members()).toEqual([])
  })

  it('answers 404 for an unknown or blocked user and a bad id', async () => {
    await loginTo(slots)
    expect((await call('PUT', 'slots', '0190f0a0-0000-7000-8000-00000000dead', await apiToken(slots))).status).toBe(404)
    expect((await call('PUT', 'slots', 'not-a-uuid', await apiToken(slots))).status).toBe(404)
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    expect((await call('PUT', 'slots', userId, await apiToken(slots))).status).toBe(404)
  })

  it('limits the calls of one project', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 22; i++) statuses.push((await call('DELETE', 'slots', userId, await apiToken(slots))).status)
    expect(statuses.slice(0, 20).every((s) => s === 204)).toBe(true)
    expect(statuses.slice(20)).toEqual([429, 429])
    // the other project has its own limit
    expect((await call('DELETE', 'rozliczka', userId, await apiToken(rozliczka))).status).toBe(204)
  })

  it('tells a project if a user may use it now', async () => {
    const ask = async (c: KeyedApp, user = userId) => {
      const res = await hub.fetch(`${ISSUER}/api/apps/${c.id}/members/${user}/access`, { headers: { authorization: `Bearer ${await apiToken(c)}` } })
      return res.status === 200 ? (await res.json() as { access: boolean }).access : res.status
    }
    expect(await ask(slots)).toBe(true)
    await db.updateTable('apps').set({ access: 'selected' }).where('id', '=', 'slots').execute()
    expect(await ask(slots)).toBe(false)
    await db.insertInto('app_access').values({ app_id: 'slots', user_id: uuidFromString(userId) }).execute()
    expect(await ask(slots)).toBe(true)
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    expect(await ask(slots)).toBe(false)
    expect(await ask(rozliczka, '0190f0a0-0000-7000-8000-00000000dead')).toBe(false)
    // its own limit, 5 in this test, does not use up the one for adding members
    expect(await ask(slots)).toBe(false)
    expect(await ask(slots)).toBe(429)
    expect((await call('DELETE', 'slots', userId, await apiToken(slots))).status).toBe(204)
    // without a token, or with the token of another project
    expect((await hub.fetch(`${ISSUER}/api/apps/rozliczka/members/${userId}/access`)).status).toBe(401)
    expect((await hub.fetch(`${ISSUER}/api/apps/rozliczka/members/${userId}/access`, { headers: { authorization: `Bearer ${await apiToken(slots)}` } })).status).toBe(403)
  })

  it('answers 404 for other API paths', async () => {
    expect((await hub.fetch(`${ISSUER}/api/apps/slots/members`)).status).toBe(404)
  })
})
