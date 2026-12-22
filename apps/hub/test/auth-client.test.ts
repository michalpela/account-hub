import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createAuthClient, memoryStore, SQL_SCHEMA, sqlStore, type HubUser, type SessionStore } from '@account-hub/auth-client'
import type { Db } from '@account-hub/db'
import express from 'express'
import { importJWK, SignJWT, type JWK } from 'jose'
import { CompiledQuery } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../src/apps.ts'
import { proxyFetch } from './fake-google.ts'
import { Browser, freshDb, ISSUER, startHub, type TestHub } from './helpers.ts'

const PROJECT = 'https://slots.test'

let db: Db
let hub: TestHub
let server: Server
let projectFetch: typeof fetch
let store: SessionStore & { raw?: never }
let sessions: ReturnType<typeof memoryStore>
let logins: HubUser[] = []
let deleted: string[] = []

const google = () => {
  if (!hub.google) throw new Error('fake Google missing')
  return hub.google
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)
  const { privateJwk, publicJwk } = await generateAppKey('slots')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'slots', name: 'Slots', url: `${PROJECT}/`, redirect_uris: [`${PROJECT}/auth/callback`], jwks: { keys: [publicJwk] }, listed: false,
  })))
  sessions = memoryStore()
  store = sessions
  const auth = createAuthClient({
    issuer: ISSUER, clientId: 'slots', clientKey: JSON.stringify(privateJwk), baseUrl: PROJECT,
    cookieSecret: 'test-cookie-secret-test-cookie-secret', sessions: store, fetch: hub.fetch,
    onLogin: (user) => {
      logins.push(user)
      return Promise.resolve(`local-${user.sub}`)
    },
    onDeleteUser: (sub) => {
      deleted.push(sub)
      return Promise.resolve()
    },
  })
  const app = express()
  app.set('trust proxy', 1)
  app.use(auth.router())
  app.use(auth.session())
  app.get('/', (req, res) => { res.json({ page: 'home', user: auth.user(req) ?? null }) })
  app.get('/private', auth.requireLogin(), (req, res) => { res.json({ page: 'private', query: req.query, user: auth.user(req) ?? null }) })
  app.post('/private', auth.requireLogin(), (_req, res) => { res.json({ ok: true }) })
  app.get('/fresh', async (_req, res) => { await auth.startLogin(res, { returnTo: '/private', maxAge: 300 }) })
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  projectFetch = proxyFetch(PROJECT, (server.address() as AddressInfo).port)
})
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'user_apps', 'users'] as const) await db.deleteFrom(table).execute()
  google().profile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala', picture: 'https://img.test/a.png' }
  logins = []
  deleted = []
})

const browser = (headers: Record<string, string> = {}) => new Browser({ ...hub, routes: { ...hub.routes, [PROJECT]: projectFetch } }, headers)

/** Follows redirects through the project, the hub and Google until a page answers. */
async function open(b: Browser, url: string) {
  let { url: at, response } = await b.follow(url)
  // the browser stops at the first origin it does not know, so keep going
  for (let i = 0; i < 5 && response.status >= 300 && response.status < 400; i++) ({ url: at, response } = await b.follow(at))
  return { url: at, response }
}

describe('auth client', () => {
  it('logs in through the hub and comes back to the page that needed the login', async () => {
    const b = browser({ 'accept-language': 'pl' })
    const { url, response } = await open(b, `${PROJECT}/private?x=1`)
    expect(url).toBe(`${PROJECT}/private?x=1`)
    const body = await response.json() as { user: { userId: string; sub: string } }
    expect(body.user.sub).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.user.userId).toBe(`local-${body.user.sub}`)
    expect(logins[0]).toMatchObject({ name: 'Ala', email: 'ala@gmail.test', emailVerified: true, picture: 'https://img.test/a.png', locale: 'pl' })
    expect(logins[0]?.authTime.getTime()).toBeGreaterThan(Date.now() - 60_000)
  })

  it('uses a __Host- session cookie and removes the login cookie', async () => {
    const b = browser()
    await open(b, `${PROJECT}/private`)
    const cookie = b.cookie('__Host-session')
    expect(cookie?.attributes).toMatch(/HttpOnly/)
    expect(cookie?.attributes).toMatch(/Secure/)
    expect(cookie?.attributes).toMatch(/SameSite=Lax/)
    expect(cookie?.attributes).not.toMatch(/Domain/i)
    expect(b.cookie('__Host-session_login')).toBeUndefined()
  })

  for (const target of ['//evil.test/x', '/\\evil.test', 'https://evil.test/', '/%0d%0aLocation:%20https://evil.test', 'javascript:alert(1)']) {
    it(`never returns to ${target} after the login`, async () => {
      const { url } = await open(browser(), `${PROJECT}/auth/login?return_to=${encodeURIComponent(target)}`)
      expect(new URL(url).origin).toBe(PROJECT)
    })
  }

  it('refuses a callback opened in a browser that did not start the login', async () => {
    const attacker = browser()
    const { url } = await attacker.follow(`${PROJECT}/private`, {}, `${PROJECT}/auth/callback`)
    expect(url.startsWith(`${PROJECT}/auth/callback?code=`)).toBe(true)
    const victim = browser()
    const { response } = await victim.follow(url)
    expect(response.status).toBe(400)
    expect(victim.cookie('__Host-session')).toBeUndefined()
  })

  it('refuses a callback with another state', async () => {
    const b = browser()
    const { url } = await b.follow(`${PROJECT}/private`, {}, `${PROJECT}/auth/callback`)
    const tampered = new URL(url)
    tampered.searchParams.set('state', 'other')
    const { response } = await b.follow(tampered.href)
    expect(response.status).toBe(400)
    expect(b.cookie('__Host-session')).toBeUndefined()
  })

  it('shows "cancelled" when the user cancels at Google', async () => {
    google().denyNext = true
    const b = browser()
    const { url, response } = await open(b, `${PROJECT}/private`)
    const form = Browser.form(await response.text(), /\/abort$/)
    const back = await b.submit(new URL(form.action, url).href, form.fields)
    expect(back.url.startsWith(`${PROJECT}/auth/callback?error=access_denied`)).toBe(true)
    expect(await back.response.text()).toBe('Login cancelled.')
  })

  it('gives a new session id on every login', async () => {
    const b = browser()
    await open(b, `${PROJECT}/private`)
    const first = b.cookie('__Host-session')?.value
    await open(b, `${PROJECT}/auth/login`)
    const second = b.cookie('__Host-session')?.value
    expect(second).not.toBe(first)
    const res = await projectFetch(`${PROJECT}/`, { headers: { cookie: `__Host-session=${first ?? ''}` } })
    expect((await res.json() as { user: unknown }).user).toBeNull()
  })

  it('logs out only from its own pages', async () => {
    const b = browser()
    await open(b, `${PROJECT}/private`)
    expect((await b.submit(`${PROJECT}/auth/logout`, {}, 'https://evil.test')).response.status).toBe(403)
    const nullOrigin = (site: string) => b.request(`${PROJECT}/auth/logout`, {
      method: 'POST', redirect: 'manual', headers: { origin: 'null', 'sec-fetch-site': site },
    })
    expect((await nullOrigin('cross-site')).status).toBe(403)
    expect((await nullOrigin('same-origin')).status).toBe(303)
    await open(b, `${PROJECT}/private`)
    expect((await (await b.request(`${PROJECT}/`)).json() as { user: unknown }).user).not.toBeNull()
    await b.submit(`${PROJECT}/auth/logout`)
    expect(b.cookie('__Host-session')).toBeUndefined()
    expect((await (await b.request(`${PROJECT}/`)).json() as { user: unknown }).user).toBeNull()
  })

  it('answers 401 instead of a redirect to a POST without login', async () => {
    const res = await projectFetch(`${PROJECT}/private`, { method: 'POST' })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'login_required' })
  })

  it('can ask the hub for a fresh login (max_age)', async () => {
    const b = browser()
    const first = await b.request(`${PROJECT}/fresh`)
    const hubUrl = new URL(first.headers.get('location') ?? '')
    expect(hubUrl.origin).toBe(ISSUER)
    expect(hubUrl.searchParams.get('max_age')).toBe('300')
    const { url } = await open(b, hubUrl.href)
    expect(url).toBe(`${PROJECT}/private`)
  })

  it('ends a session after the idle time', async () => {
    const b = browser()
    await open(b, `${PROJECT}/private`)
    const { hashId } = await import('@account-hub/auth-client')
    const idHash = hashId(b.cookie('__Host-session')?.value ?? '')
    await sessions.touch(idHash, new Date(Date.now() - 1000))
    expect((await (await b.request(`${PROJECT}/`)).json() as { user: unknown }).user).toBeNull()
    expect(await sessions.get(idHash)).toBeUndefined()
  })

})

describe('account deletion from the hub', () => {
  async function hubToken(over: { typ?: string; aud?: string; exp?: string; key?: JWK; jti?: string } = {}) {
    const jwk = over.key ?? hub.config.signingKeys.keys[0]
    if (!jwk) throw new Error('hub has no signing key')
    return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: jwk.kid ?? '', typ: over.typ ?? 'account-deletion+jwt' })
      .setIssuer(ISSUER).setAudience(over.aud ?? 'slots').setSubject('0190f0a0-0000-7000-8000-000000000001')
      .setJti(over.jti ?? crypto.randomUUID()).setIssuedAt().setExpirationTime(over.exp ?? '5m')
      .sign(await importJWK(jwk, 'ES256'))
  }
  const send = async (token: string) => projectFetch(`${PROJECT}/auth/hub/delete-user`, {
    method: 'POST', headers: { 'content-type': 'application/jwt' }, body: token,
  })

  it('deletes the user once and ends their sessions', async () => {
    await sessions.create('x'.repeat(64), {
      userId: 'u', sub: '0190f0a0-0000-7000-8000-000000000001', authTime: new Date(), createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000), idleExpiresAt: new Date(Date.now() + 60_000),
    })
    const token = await hubToken()
    expect((await send(token)).status).toBe(204)
    expect(deleted).toEqual(['0190f0a0-0000-7000-8000-000000000001'])
    expect(await sessions.get('x'.repeat(64))).toBeUndefined()
    const again = await send(token)
    expect(again.status).toBe(401)
    expect(deleted).toHaveLength(1)
  })

  it('refuses a token of another type, for another project, too long or signed by someone else', async () => {
    const { privateJwk } = await generateAppKey('evil')
    for (const token of [
      await hubToken({ typ: 'JWT' }),
      await hubToken({ aud: 'rozliczka' }),
      await hubToken({ exp: '1h' }),
      await hubToken({ key: privateJwk }),
      'not-a-jwt',
    ]) {
      expect((await send(token)).status).toBe(401)
    }
    expect(deleted).toEqual([])
  })
})

describe('sql store', () => {
  it('uses the same tables as the home page migration', async () => {
    const columns = async () => (await db.executeQuery<{ t: string; c: string; ty: string }>(CompiledQuery.raw(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, COLUMN_TYPE AS ty FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('hub_sessions', 'hub_once') ORDER BY t, ORDINAL_POSITION`,
    ))).rows
    const fromMigration = await columns()
    await db.executeQuery(CompiledQuery.raw('DROP TABLE hub_sessions, hub_once'))
    for (const statement of SQL_SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) {
      await db.executeQuery(CompiledQuery.raw(statement))
    }
    expect(await columns()).toEqual(fromMigration)
    expect(fromMigration.length).toBe(10)
  })

  it('works with MariaDB', async () => {
    const s = sqlStore(async (text, params) => (await db.executeQuery(CompiledQuery.raw(text, params))).rows)
    const now = new Date()
    const later = new Date(now.getTime() + 60_000)
    const id = 'a'.repeat(64)
    await s.create(id, { userId: 'u1', sub: '0190f0a0-0000-7000-8000-000000000002', authTime: now, createdAt: now, expiresAt: later, idleExpiresAt: later })
    expect(await s.get(id)).toMatchObject({ userId: 'u1', sub: '0190f0a0-0000-7000-8000-000000000002' })
    expect((await s.get(id))?.expiresAt.getTime()).toBe(later.getTime())
    await s.touch(id, now)
    await s.cleanup(new Date(now.getTime() + 1))
    expect(await s.get(id)).toBeUndefined()
    expect(await s.useOnce('b'.repeat(64), later)).toBe(true)
    expect(await s.useOnce('b'.repeat(64), later)).toBe(false)
    await s.create(id, { userId: 'u1', sub: '0190f0a0-0000-7000-8000-000000000002', authTime: now, createdAt: now, expiresAt: later, idleExpiresAt: later })
    await s.deleteBySub('0190f0a0-0000-7000-8000-000000000002')
    expect(await s.get(id)).toBeUndefined()
  })
})
