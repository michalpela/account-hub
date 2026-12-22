import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { uuidFromString, type Db } from '@account-hub/db'
import { silentLogger } from '@account-hub/web'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../../hub/src/apps.ts'
import { proxyFetch } from '../../hub/test/fake-google.ts'
import { Browser, freshDb, ISSUER, startHub, type TestHub } from '../../hub/test/helpers.ts'
import { createHomeApp } from '../src/app.ts'
import { homeConfigFromEnv } from '../src/config.ts'

const HOME = 'https://home.test'

let db: Db
let hub: TestHub
let server: Server
let homeFetch: typeof fetch

const google = () => {
  if (!hub.google) throw new Error('fake Google missing')
  return hub.google
}

async function addListedApp(id: string, name: string, listed = true) {
  const { publicJwk } = await generateAppKey(id)
  await saveApp(db, parseAppSpec(JSON.stringify({
    id, name, description: `${name} description`, url: `https://${id}.test/`,
    redirect_uris: [`https://${id}.test/auth/callback`], jwks: { keys: [publicJwk] }, listed,
  })))
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)
  const { privateJwk, publicJwk } = await generateAppKey('home')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'home', name: 'pepelke.com', url: `${HOME}/`, redirect_uris: [`${HOME}/auth/callback`],
    post_logout_redirect_uris: [`${HOME}/`], jwks: { keys: [publicJwk] }, listed: false,
  })))
  const config = homeConfigFromEnv({
    HOME_URL: HOME, ISSUER, DB_NAME: 'account_hub_test', DB_USER: 'hub', DB_PASSWORD: 'hub-local-only',
    HOME_CLIENT_KEY: JSON.stringify(privateJwk), HOME_COOKIE_SECRET: 'home-cookie-secret-home-cookie-secret',
  })
  const { app } = createHomeApp({ config, db, log: silentLogger, fetch: hub.fetch })
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  homeFetch = proxyFetch(HOME, (server.address() as AddressInfo).port)
})
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'hub_sessions', 'app_logins', 'user_apps', 'users'] as const) {
    await db.deleteFrom(table).execute()
  }
  await db.deleteFrom('apps').where('id', '!=', 'home').execute()
  google().profile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala <b>Kowalska</b>' }
})

const browser = (headers: Record<string, string> = { 'accept-language': 'pl' }) =>
  new Browser({ ...hub, routes: { ...hub.routes, [HOME]: homeFetch } }, headers)

async function loggedIn(headers?: Record<string, string>) {
  const b = browser(headers)
  const { url } = await b.follow(`${HOME}/auth/login`)
  expect(url).toBe(`${HOME}/`)
  return b
}

const text = async (b: Browser, url: string) => (await b.request(url)).text()

describe('home page', () => {
  it('shows the login button and the listed apps to visitors', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addListedApp('hidden', 'Hidden', false)
    const page = await text(browser(), `${HOME}/`)
    expect(page).toContain('<html lang="pl">')
    expect(page).toContain('Zaloguj się przez Google')
    expect(page).toContain('Rozliczka')
    expect(page).not.toContain('Hidden')
    expect(page).not.toContain('>pepelke.com</strong>') // the home app itself is not listed
  })

  it('logs in and shows the user apps and the other available apps', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addListedApp('slots', 'Slots')
    const b = await loggedIn()
    const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
    await db.insertInto('user_apps').values({ user_id: user.id, app_id: 'slots' }).execute()
    const page = await text(b, `${HOME}/`)
    expect(page).toContain('Cześć, Ala &lt;b&gt;Kowalska&lt;/b&gt;') // escaped
    const [mine = '', available = ''] = page.split('Dostępne aplikacje')
    expect(mine).toContain('Slots')
    expect(mine).not.toContain('Rozliczka')
    expect(available).toContain('Rozliczka')
    expect(available).not.toContain('Slots')
  })

  it('uses the language of the browser for visitors and English for unknown languages', async () => {
    expect(await text(browser({ 'accept-language': 'en-GB' }), `${HOME}/`)).toContain('Log in with Google')
    expect(await text(browser({ 'accept-language': 'de' }), `${HOME}/`)).toContain('<html lang="en">')
  })

  it('sends strict security headers', async () => {
    const res = await homeFetch(`${HOME}/`)
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(res.headers.get('strict-transport-security')).toContain('max-age=')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  it('shows a translated 404 page', async () => {
    const res = await browser().request(`${HOME}/nope`)
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('Nie ma takiej strony')
  })
})

describe('settings', () => {
  it('need a login', async () => {
    const res = await browser().request(`${HOME}/settings`)
    expect(res.status).toBe(303)
    expect(new URL(res.headers.get('location') ?? '').origin).toBe(ISSUER)
  })

  it('show the account and change the language for the hub and the apps', async () => {
    const b = await loggedIn()
    const page = await text(b, `${HOME}/settings`)
    expect(page).toContain('ala@gmail.test')
    const form = Browser.form(page, /\/settings\/language$/)
    const { url, response } = await b.submit(`${HOME}${form.action}`, { ...form.fields, locale: 'en' })
    expect(url).toBe(`${HOME}/settings?saved=1`)
    const after = await response.text()
    expect(after).toContain('<html lang="en">')
    expect(after).toContain('Saved.')
    expect((await db.selectFrom('users').select('locale').executeTakeFirstOrThrow()).locale).toBe('en')
  })

  it('refuse a language change from another site, without the token or with an unknown language', async () => {
    const b = await loggedIn()
    const form = Browser.form(await text(b, `${HOME}/settings`), /\/settings\/language$/)
    const target = `${HOME}${form.action}`
    expect((await b.submit(target, { ...form.fields, locale: 'en' }, 'https://evil.test')).response.status).toBe(403)
    expect((await b.submit(target, { locale: 'en' })).response.status).toBe(403)
    expect((await b.submit(target, { ...form.fields, csrf: 'x'.repeat(43), locale: 'en' })).response.status).toBe(403)
    expect((await b.submit(target, { ...form.fields, locale: 'xx' })).response.status).toBe(400)
    expect((await db.selectFrom('users').select('locale').executeTakeFirstOrThrow()).locale).toBe('pl')
  })

  it('treat a blocked account as logged out', async () => {
    const b = await loggedIn()
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    expect(await text(b, `${HOME}/`)).toContain('Zaloguj się przez Google')
  })
})

describe('logout', () => {
  it('logs out of the home page and the hub, and comes back home', async () => {
    const b = await loggedIn()
    const { url, response } = await b.submit(`${HOME}/auth/logout`)
    expect(url.startsWith(`${ISSUER}/session/end`)).toBe(true)
    const confirm = Browser.form(await response.text(), /\/session\/end\/confirm$/)
    const done = await b.submit(new URL(confirm.action, ISSUER).href, { ...confirm.fields, logout: 'yes' })
    expect(done.url).toBe(`${HOME}/`)
    expect(await done.response.text()).toContain('Zaloguj się przez Google')
    expect(b.cookie('__Host-hub_session')).toBeUndefined()
    expect(b.cookie('__Host-session')).toBeUndefined()
    expect(await db.selectFrom('hub_sessions').select('sub').execute()).toEqual([])
  })
})

describe('sessions', () => {
  it('are stored in the database only as hashes', async () => {
    const b = await loggedIn()
    const cookie = b.cookie('__Host-session')?.value ?? ''
    const rows = await db.selectFrom('hub_sessions').selectAll().execute()
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(cookie)
    const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
    expect(uuidFromString(rows[0]?.sub ?? '').equals(user.id)).toBe(true)
  })
})
