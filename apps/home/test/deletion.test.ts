import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createAuthClient, memoryStore } from '@account-hub/auth-client'
import type { Db } from '@account-hub/db'
import { silentLogger } from '@account-hub/web'
import express from 'express'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../../hub/src/apps.ts'
import { runDeletions } from '../../hub/src/deletion.ts'
import { proxyFetch } from '../../hub/test/fake-google.ts'
import { Browser, freshDb, ISSUER, startHub, type TestHub } from '../../hub/test/helpers.ts'
import { createHomeApp } from '../src/app.ts'
import { homeConfigFromEnv } from '../src/config.ts'

const HOME = 'https://home.test'
const SLOTS = 'https://slots.test'

let db: Db
let hub: TestHub
const servers: Server[] = []
let homeFetch: typeof fetch
let slotsFetch: typeof fetch
let deletedInSlots: string[] = []
let slotsAnswer = 204

async function listen(app: express.Express, origin: string) {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  servers.push(server)
  return proxyFetch(origin, (server.address() as AddressInfo).port)
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)

  const home = await generateAppKey('home')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'home', name: 'pepelke.com', url: `${HOME}/`, redirect_uris: [`${HOME}/auth/callback`],
    post_logout_redirect_uris: [`${HOME}/`], jwks: { keys: [home.publicJwk] }, listed: false,
  })))
  const config = homeConfigFromEnv({
    HOME_URL: HOME, ISSUER, DB_NAME: 'account_hub_test', DB_USER: 'hub', DB_PASSWORD: 'hub-local-only',
    HOME_CLIENT_KEY: JSON.stringify(home.privateJwk), HOME_COOKIE_SECRET: 'home-cookie-secret-home-cookie-secret',
    PRIVACY_CONTROLLER: 'Test Controller', PRIVACY_EMAIL: 'privacy@example.test',
  })
  homeFetch = await listen(createHomeApp({ config, db, log: silentLogger, fetch: hub.fetch }).app, HOME)

  // a project with its own data, which must be deleted with the account
  const slots = await generateAppKey('slots')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'slots', name: 'Slots', url: `${SLOTS}/`, redirect_uris: [`${SLOTS}/auth/callback`],
    jwks: { keys: [slots.publicJwk] }, delete_url: `${SLOTS}/auth/hub/delete-user`, listed: false,
  })))
  const auth = createAuthClient({
    issuer: ISSUER, clientId: 'slots', clientKey: JSON.stringify(slots.privateJwk), baseUrl: SLOTS,
    cookieSecret: 's'.repeat(32), sessions: memoryStore(), fetch: hub.fetch,
    onLogin: async (user) => {
      await auth.members.add(user.sub)
      return user.sub
    },
    onDeleteUser: (sub) => {
      deletedInSlots.push(sub)
      return Promise.resolve()
    },
  })
  const slotsApp = express()
  slotsApp.use((_req, res, next) => {
    if (slotsAnswer === 204) {
      next()
      return
    }
    res.status(slotsAnswer).end()
  })
  slotsApp.use(auth.router())
  slotsApp.use(auth.session())
  slotsApp.get('/', (req, res) => { res.json({ user: auth.user(req) ?? null }) })
  slotsFetch = await listen(slotsApp, SLOTS)
})
afterAll(async () => {
  for (const s of servers) await new Promise((resolve) => { s.close(resolve) })
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'hub_sessions', 'deletion_jobs', 'app_logins', 'user_apps', 'users'] as const) {
    await db.deleteFrom(table).execute()
  }
  if (hub.google) hub.google.profile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala' }
  deletedInSlots = []
  slotsAnswer = 204
})

const routes = () => ({ ...hub.routes, [HOME]: homeFetch, [SLOTS]: slotsFetch })
const browser = () => new Browser({ ...hub, routes: routes() }, { 'accept-language': 'en' })
/** fetch for the cron job: it may reach only the project servers. */
const cronFetch: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString())
  const route = (routes() as Record<string, typeof fetch | undefined>)[url.origin]
  if (!route) return Promise.reject(new Error(`no route to ${url.origin}`))
  return route(url.href, init)
}
const cron = () => runDeletions({ db, issuer: ISSUER, signingKeys: hub.config.signingKeys, log: silentLogger, fetch: cronFetch })

/** Logs in to slots and to the home page, like a user of both. */
async function userOfSlots() {
  const b = browser()
  await b.follow(`${SLOTS}/auth/login`)
  const { url } = await b.follow(`${HOME}/auth/login`)
  expect(url).toBe(`${HOME}/`)
  const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
  return { b, id: user.id }
}

async function deleteAccount(b: Browser) {
  const page = await (await b.request(`${HOME}/settings/delete`)).text()
  const form = Browser.form(page, /\/settings\/delete$/)
  return b.submit(`${HOME}${form.action}`, { ...form.fields, confirm: 'yes' })
}

describe('account deletion', () => {
  it('lists the apps with data and needs the box to be ticked', async () => {
    const { b, id } = await userOfSlots()
    const page = await (await b.request(`${HOME}/settings/delete`)).text()
    expect(page).toMatch(/wspólne wydatki, mogą zostać|shared expenses, may stay/) // said before the user confirms
    expect(page).toContain('<li>Slots</li>')
    const form = Browser.form(page, /\/settings\/delete$/)
    const { url } = await b.submit(`${HOME}${form.action}`, form.fields)
    expect(url).toBe(`${HOME}/settings/delete?confirm=missing`)
    const user = await db.selectFrom('users').select('deletion_requested_at').where('id', '=', id).executeTakeFirstOrThrow()
    expect(user.deletion_requested_at).toBeNull()
  })

  it('blocks the account at once, ends all sessions and queues the projects', async () => {
    const { b, id } = await userOfSlots()
    const sub = (await db.selectFrom('hub_sessions').select('sub').executeTakeFirstOrThrow()).sub
    const { url, response } = await deleteAccount(b)
    expect(url).toBe(`${HOME}/deleted`)
    expect(await response.text()).toContain('Your account is being deleted')
    const user = await db.selectFrom('users').select(['disabled_at', 'deletion_requested_at']).where('id', '=', id).executeTakeFirstOrThrow()
    expect(user.disabled_at).toBeInstanceOf(Date)
    expect(user.deletion_requested_at).toBeInstanceOf(Date)
    expect(await db.selectFrom('hub_sessions').select('sub').execute()).toEqual([])
    const { rows } = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM oidc_store WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.accountId')) = ${sub}`.execute(db)
    expect(Number(rows[0]?.n)).toBe(0)
    expect(await db.selectFrom('deletion_jobs').select(['app_id', 'status']).execute()).toEqual([{ app_id: 'slots', status: 'pending' }])
    // logged out of the home page and the hub: logging in again is refused while the deletion runs
    expect(b.cookie('__Host-session', HOME)).toBeUndefined()
    const again = await b.follow(`${HOME}/auth/login`)
    expect(again.response.status).toBe(403)
  })

  it('the cron job tells the project, then deletes the account; a new login makes a new account', async () => {
    const { b, id } = await userOfSlots()
    const sub = (await db.selectFrom('hub_sessions').select('sub').executeTakeFirstOrThrow()).sub
    await deleteAccount(b)
    expect(await cron()).toMatchObject({ sent: 1, done: 1, deletedUsers: 1 })
    expect(deletedInSlots).toEqual([sub])
    expect(await db.selectFrom('users').select('id').where('id', '=', id).execute()).toEqual([])
    expect(await db.selectFrom('user_apps').select('app_id').execute()).toEqual([])
    expect(await db.selectFrom('deletion_jobs').select('id').execute()).toEqual([])
    const audit = await db.selectFrom('audit_log').select('event').where('event', 'like', 'account.%').orderBy('id').execute()
    expect(audit.map((a) => a.event)).toEqual(['account.deletion_requested', 'account.deleted'])

    const fresh = browser()
    await fresh.follow(`${HOME}/auth/login`)
    const newUser = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
    expect(newUser.id.equals(id)).toBe(false)
  })

  it('retries when the project does not answer, and keeps the account until then', async () => {
    const { b, id } = await userOfSlots()
    await deleteAccount(b)
    slotsAnswer = 503
    expect(await cron()).toMatchObject({ sent: 1, retried: 1, deletedUsers: 0 })
    const job = await db.selectFrom('deletion_jobs').selectAll().executeTakeFirstOrThrow()
    expect(job).toMatchObject({ status: 'pending', attempts: 1, last_error: 'HTTP 503' })
    expect(job.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 4 * 60 * 1000)
    expect(await cron()).toMatchObject({ sent: 0 }) // not due yet
    expect(await db.selectFrom('users').select('id').where('id', '=', id).execute()).toHaveLength(1)
  })

  it('asks for a fresh login when the last one is old', async () => {
    const { b, id } = await userOfSlots()
    await db.updateTable('hub_sessions').set({ auth_time: new Date(Date.now() - 3600_000) }).execute()
    const res = await b.request(`${HOME}/settings/delete`)
    const target = new URL(res.headers.get('location') ?? '')
    expect(target.origin).toBe(ISSUER)
    expect(target.searchParams.get('max_age')).toBe('600')
    // a post with an old login is not accepted either
    const csrfPage = await b.follow(target.href)
    expect(csrfPage.url).toBe(`${HOME}/settings/delete`)
    await db.updateTable('hub_sessions').set({ auth_time: new Date(Date.now() - 3600_000) }).execute()
    const form = Browser.form(await csrfPage.response.text(), /\/settings\/delete$/)
    // refused: the browser goes through a new login and ends on the confirmation page again
    const { url } = await b.submit(`${HOME}${form.action}`, { ...form.fields, confirm: 'yes' }, HOME)
    expect(url).toBe(`${HOME}/settings/delete`)
    const user = await db.selectFrom('users').select('deletion_requested_at').where('id', '=', id).executeTakeFirstOrThrow()
    expect(user.deletion_requested_at).toBeNull()
  })

  it('refuses a deletion posted from another site or without the token', async () => {
    const { b, id } = await userOfSlots()
    const form = Browser.form(await (await b.request(`${HOME}/settings/delete`)).text(), /\/settings\/delete$/)
    expect((await b.submit(`${HOME}${form.action}`, { ...form.fields, confirm: 'yes' }, 'https://evil.test')).response.status).toBe(403)
    expect((await b.submit(`${HOME}${form.action}`, { confirm: 'yes' })).response.status).toBe(403)
    const user = await db.selectFrom('users').select('deletion_requested_at').where('id', '=', id).executeTakeFirstOrThrow()
    expect(user.deletion_requested_at).toBeNull()
  })
})

