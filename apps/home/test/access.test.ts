import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hashId } from '@account-hub/auth-client'
import { uuidFromString, uuidToString, type AppAccess, type Db } from '@account-hub/db'
import { silentLogger } from '@account-hub/web'
import type { Express } from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDemoApp } from '../../demo/src/app.ts'
import { demoConfigFromEnv } from '../../demo/src/config.ts'
import { generateAppKey, parseAppSpec, saveApp } from '../../hub/src/apps.ts'
import { cleanup } from '../../hub/src/deletion.ts'
import { proxyFetch } from '../../hub/test/fake-google.ts'
import { Browser, freshDb, ISSUER, startHub, type TestHub } from '../../hub/test/helpers.ts'
import { createHomeApp } from '../src/app.ts'
import { homeConfigFromEnv } from '../src/config.ts'

const HOME = 'https://home.test'
const DEMO = 'https://demo.test'
const PANEL = `${HOME}/admin/apps/demo`

let db: Db
let hub: TestHub
let homeFetch: typeof fetch
let demoFetch: typeof fetch
/** The hub as the test page sees it; tests turn it off. */
let hubDown = false
const servers: Server[] = []

async function listen(app: Express, origin: string) {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  servers.push(server)
  return proxyFetch(origin, (server.address() as AddressInfo).port)
}

beforeAll(async () => {
  db = await freshDb()
  const plenty = { limit: 10_000, windowSeconds: 600 }
  hub = await startHub(db, undefined, { authorize: plenty, login: plenty, token: plenty, api: plenty, access: plenty }, undefined, 10_000)
  const home = await generateAppKey('home')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'home', name: 'pepelke.com', url: `${HOME}/`, redirect_uris: [`${HOME}/auth/callback`],
    post_logout_redirect_uris: [`${HOME}/`], jwks: { keys: [home.publicJwk] }, listed: false,
  })))
  const demo = await generateAppKey('demo')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'demo', name: 'Demo app', url: `${DEMO}/`, redirect_uris: [`${DEMO}/auth/callback`],
    post_logout_redirect_uris: [`${DEMO}/`], jwks: { keys: [demo.publicJwk] },
    privacy: { pl: 'Opis prywatności aplikacji demo.', en: 'Privacy text of the demo app.' },
  })))
  const config = homeConfigFromEnv({
    HOME_URL: HOME, ISSUER, DB_NAME: 'account_hub_test', DB_USER: 'hub', DB_PASSWORD: 'hub-local-only',
    HOME_CLIENT_KEY: JSON.stringify(home.privateJwk), HOME_COOKIE_SECRET: 'home-cookie-secret-home-cookie-secret',
    PRIVACY_CONTROLLER: 'Test Controller', PRIVACY_EMAIL: 'privacy@example.test',
  })
  homeFetch = await listen(createHomeApp({ config, db, log: silentLogger, fetch: hub.fetch, floodLimit: 10_000 }).app, HOME)
  demoFetch = await listen(createDemoApp({
    issuer: ISSUER, baseUrl: DEMO, clientId: 'demo', clientKey: JSON.stringify(demo.privateJwk), cookieSecret: 'd'.repeat(32),
    accessCheck: { cacheSeconds: 0, graceSeconds: 1 },
    fetch: (...args) => (hubDown ? Promise.reject(new Error('hub is down')) : hub.fetch(...args)),
  }), DEMO)
})
afterAll(async () => {
  for (const s of servers) await new Promise((resolve) => { s.close(resolve) })
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  hubDown = false
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'hub_sessions', 'app_logins', 'user_apps', 'app_access', 'app_invites', 'users'] as const) {
    await db.deleteFrom(table).execute()
  }
  await setAccess('selected')
})

const setAccess = (access: AppAccess) => db.updateTable('apps').set({ access }).where('id', '=', 'demo').execute()

const googleId = (email: string) => `google-${Buffer.from(email).toString('hex')}`

/** A browser of the person with this address; everybody has their own Google account. */
class Person extends Browser {
  readonly email: string
  constructor(email: string) {
    super({ ...hub, routes: { ...hub.routes, [HOME]: homeFetch, [DEMO]: demoFetch } }, { 'accept-language': 'en' })
    this.email = email
  }

  async open(url: string) {
    if (hub.google) hub.google.profile = { sub: googleId(this.email), email: this.email, email_verified: true, name: `Name of ${this.email}` }
    const { url: at, response } = await this.follow(url)
    return { at, status: response.status, page: await response.text() }
  }

  /** Sends the form with this action from the page. */
  async send(page: string, action: string, fields: Record<string, string> = {}) {
    const form = Browser.form(page, new RegExp(`${action}$`))
    const { url, response } = await this.submit(`${HOME}${form.action}`, { ...form.fields, ...fields })
    return { at: url, status: response.status, page: await response.text() }
  }
}

/** By the exact address: the column itself ignores accents. */
const userId = async (email: string) => {
  const user = (await db.selectFrom('users').select(['id', 'email']).execute()).find((u) => u.email === email)
  if (!user) throw new Error(`no user ${email}`)
  return user.id
}

async function person(email: string) {
  const p = new Person(email)
  await p.open(`${HOME}/auth/login`)
  return p
}
async function admin() {
  const p = await person('admin@gmail.test')
  await db.updateTable('users').set({ admin: true }).where('id', '=', await userId(p.email)).execute()
  return p
}
const events = async () => (await db.selectFrom('audit_log').selectAll()
  .where((eb) => eb.or([eb('event', 'like', 'access.%'), eb('event', 'like', 'invite.%'), eb('event', 'like', 'user.%blocked')])).orderBy('id').execute())

describe('access to an app', () => {
  it('is refused by the hub, also with single sign-on, and the project gets no code', async () => {
    const ala = await person('ala@gmail.test')
    const { at, status, page } = await ala.open(`${DEMO}/`)
    expect(at.startsWith(`${ISSUER}/interaction/`)).toBe(true)
    expect(status).toBe(403)
    expect(page).toContain('No access to this app')
    expect(page).toContain('ala@gmail.test')
    expect(ala.cookie('__Host-demo')).toBeUndefined()
    expect(await db.selectFrom('app_logins').select('app_id').where('app_id', '=', 'demo').execute()).toEqual([])
  })

  it('is answered with access_denied when the project asks without showing pages (prompt=none)', async () => {
    const ala = await person('ala@gmail.test')
    const start = await ala.request(`${DEMO}/auth/login`)
    const url = new URL(start.headers.get('location') ?? '')
    url.searchParams.set('prompt', 'none')
    const res = await ala.request(url.href)
    expect(new URL(res.headers.get('location') ?? '').searchParams.get('error')).toBe('access_denied')
  })

  it('works for selected people and administrators, by the setting of the app', async () => {
    const boss = await admin()
    const ala = await person('ala@gmail.test')
    await db.insertInto('app_access').values({ app_id: 'demo', user_id: await userId(ala.email) }).execute()
    const may = async (p: Person) => {
      p.cookies.clear()
      return (await p.open(`${DEMO}/`)).page.includes('You have access to this page.')
    }
    expect([await may(boss), await may(ala)]).toEqual([true, true])
    await setAccess('admins')
    expect([await may(boss), await may(ala)]).toEqual([true, false])
    await setAccess('everyone')
    expect(await may(new Person('other@gmail.test'))).toBe(true)
  })

  it('is not given by a code from before the access was taken away', async () => {
    const ala = await person('ala@gmail.test')
    const id = await userId(ala.email)
    await db.insertInto('app_access').values({ app_id: 'demo', user_id: id }).execute()
    const { url } = await ala.follow(`${DEMO}/`, {}, `${DEMO}/auth/callback`)
    expect(url).toContain('code=')
    await db.deleteFrom('app_access').execute()
    expect((await ala.request(url)).status).toBe(400)
    expect(ala.cookie('__Host-demo')).toBeUndefined()
  })

  it('lets the person switch to another account, but only with the form of this login', async () => {
    const ala = await person('ala@gmail.test')
    const { at, page } = await ala.open(`${DEMO}/`)
    const form = Browser.form(page, /\/switch$/)
    const target = new URL(form.action, at).href
    expect((await ala.submit(target, {})).response.status).toBe(403)
    expect((await ala.submit(target, form.fields, 'https://evil.test')).response.status).toBe(403)

    const other = await person('other@gmail.test')
    await db.insertInto('app_access').values({ app_id: 'demo', user_id: await userId(other.email) }).execute()
    if (hub.google) hub.google.profile = { sub: googleId(other.email), email: other.email, email_verified: true, name: 'Other' }
    const { url, response } = await ala.submit(target, form.fields)
    expect(url).toBe(`${DEMO}/`)
    expect(await response.text()).toContain('Hello, Other.')
  })
})

describe('access while an app is used', () => {
  const inDemo = async () => {
    const ala = await person('ala@gmail.test')
    await db.insertInto('app_access').values({ app_id: 'demo', user_id: await userId(ala.email) }).execute()
    expect((await ala.open(`${DEMO}/`)).status).toBe(200)
    return ala
  }

  it('ends the session in the app soon after the access is taken away', async () => {
    const ala = await inDemo()
    await db.deleteFrom('app_access').execute()
    expect((await ala.open(`${DEMO}/`)).page).toContain('No access to this app')
    expect(ala.cookie('__Host-demo')).toBeUndefined()
  })

  it('ends it also for a blocked user', async () => {
    const ala = await inDemo()
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    const res = await ala.request(`${DEMO}/`)
    expect(res.status).toBe(303)
    expect(ala.cookie('__Host-demo')).toBeUndefined()
  })

  it('keeps the last answer for a short time when the hub is down, then lets nobody in', async () => {
    const ala = await inDemo()
    expect((await ala.open(`${DEMO}/`)).status).toBe(200)
    hubDown = true
    expect((await ala.open(`${DEMO}/`)).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    expect((await ala.request(`${DEMO}/`)).status).toBe(503)
    hubDown = false
    expect((await ala.open(`${DEMO}/`)).status).toBe(200) // the session is still there
  })
})

describe('apps with limited access on the home page', () => {
  it('and in the privacy policy are shown only to people who may use them', async () => {
    const boss = await admin()
    const ala = await person('ala@gmail.test')
    const sees = async (p: Person) => {
      const shown = [(await p.open(`${HOME}/`)).page.includes('Demo app'), (await p.open(`${HOME}/privacy`)).page.includes('Privacy text of the demo app.')]
      expect(shown[0]).toBe(shown[1])
      return shown[0]
    }
    const visitor = new Person('visitor@gmail.test')
    expect([await sees(visitor), await sees(ala), await sees(boss)]).toEqual([false, false, true])
    const id = await userId(ala.email)
    await db.insertInto('app_access').values({ app_id: 'demo', user_id: id }).execute()
    expect([await sees(visitor), await sees(ala)]).toEqual([false, true])
    // selected people count only with the setting "selected", also for an app they already use
    await db.insertInto('user_apps').values({ app_id: 'demo', user_id: id }).execute()
    await setAccess('admins')
    expect([await sees(ala), await sees(boss)]).toEqual([false, true])
    await setAccess('everyone')
    expect([await sees(visitor), await sees(ala)]).toEqual([true, true])
  })
})

describe('administrator panel', () => {
  it('sends people who are not administrators to the home page, and visitors to the login', async () => {
    const ala = await person('ala@gmail.test')
    for (const path of ['/admin', '/admin/apps', '/admin/apps/demo', '/admin/users', '/admin/nope']) {
      const res = await ala.request(`${HOME}${path}`)
      expect([res.status, res.headers.get('location')], path).toEqual([303, '/'])
    }
    expect((await ala.open(`${HOME}/`)).page).not.toContain('href="/admin"')
    const post = await ala.submit(`${HOME}/admin/apps/demo/access`, { access: 'everyone' })
    expect(post.url).toBe(`${HOME}/`)
    expect((await db.selectFrom('apps').select('access').where('id', '=', 'demo').executeTakeFirstOrThrow()).access).toBe('selected')

    const visitor = await new Person('v@gmail.test').request(`${HOME}/admin`)
    expect(new URL(visitor.headers.get('location') ?? '').origin).toBe(ISSUER)
    // after the login a visitor without the role ends on the home page
    expect((await new Person('v@gmail.test').open(`${HOME}/admin`)).at).toBe(`${HOME}/`)
  })

  it('stops working at once for somebody who is no longer an administrator', async () => {
    const boss = await admin()
    expect((await boss.open(`${HOME}/admin`)).at).toBe(`${HOME}/admin/apps`)
    await db.updateTable('users').set({ admin: false }).execute()
    expect((await boss.open(`${HOME}/admin/apps`)).at).toBe(`${HOME}/`)
  })

  it('needs a login from the last 30 minutes', async () => {
    const boss = await admin()
    const { page } = await boss.open(PANEL)
    const old = { auth_time: new Date(Date.now() - 31 * 60_000) }
    await db.updateTable('hub_sessions').set(old).where('id_hash', '=', hashId(boss.cookie('__Host-session')?.value ?? '')).execute()
    const res = await boss.request(PANEL)
    expect(new URL(res.headers.get('location') ?? '').searchParams.get('max_age')).toBe('1800')
    const form = Browser.form(page, /\/access$/)
    const post = await boss.request(`${HOME}${form.action}`, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...form.fields, access: 'everyone' }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: HOME },
    })
    expect(post.headers.get('location')).toBe('/admin')
    expect((await db.selectFrom('apps').select('access').where('id', '=', 'demo').executeTakeFirstOrThrow()).access).toBe('selected')
  })

  it('refuses changes from other sites and without the token', async () => {
    const boss = await admin()
    const { page } = await boss.open(PANEL)
    const form = Browser.form(page, /\/access$/)
    const target = `${HOME}${form.action}`
    expect((await boss.submit(target, { ...form.fields, access: 'everyone' }, 'https://evil.test')).response.status).toBe(403)
    expect((await boss.submit(target, { access: 'everyone' })).response.status).toBe(403)
    expect((await boss.submit(target, { csrf: 'x'.repeat(43), access: 'everyone' })).response.status).toBe(403)
    expect((await db.selectFrom('apps').select('access').where('id', '=', 'demo').executeTakeFirstOrThrow()).access).toBe('selected')
  })

  it('sets who may use an app, and does not offer the home page itself', async () => {
    const boss = await admin()
    const list = (await boss.open(`${HOME}/admin`)).page
    expect(list).toContain('Demo app')
    expect(list).toContain('Selected people')
    expect(list).not.toContain('/admin/apps/home')
    expect((await boss.open(`${HOME}/admin/apps/home`)).at).toBe(`${HOME}/admin/apps`)

    const { page } = await boss.open(PANEL)
    const saved = await boss.send(page, '/access', { access: 'admins' })
    expect(saved.at).toBe(`${PANEL}?notice=saved`)
    expect(saved.page).toContain('id="access-admins" name="access" value="admins" checked')
    expect((await boss.send(page, '/access', { access: 'nobody' })).page).toContain('This change is not possible.')
    const [entry] = await events()
    expect(entry).toMatchObject({ event: 'access.changed', app_id: 'demo' })
    expect(JSON.parse(entry?.details ?? '')).toEqual({ by: uuidToString(await userId(boss.email)), from: 'selected', to: 'admins' })
  })

  it('adds and removes a user who has an account', async () => {
    const boss = await admin()
    const ala = await person('ala@gmail.test')
    const id = uuidToString(await userId(ala.email))
    let { page } = await boss.open(PANEL)
    expect(page).toContain(`<option value="${id}">Name of ala@gmail.test (ala@gmail.test)</option>`)
    expect(page).not.toContain('(admin@gmail.test)</option>') // administrators have access anyway
    page = (await boss.send(page, '/grant', { user: id })).page
    expect(page).toContain('Access given.')
    expect(page).not.toContain(`<option value="${id}">`)
    expect((await ala.open(`${DEMO}/`)).status).toBe(200)
    expect((await boss.send(page, '/revoke')).page).toContain('Nobody yet.')
    expect((await ala.open(`${DEMO}/`)).status).toBe(403)
    expect((await boss.send(page, '/revoke', { user: 'x' })).page).toContain('This user was not found.')
    expect((await events()).map((e) => e.event)).toEqual(expect.arrayContaining(['access.granted', 'access.revoked']))
  })

  it('invites an address; the first login turns the invite into access of that user', async () => {
    const boss = await admin()
    let { page } = await boss.open(PANEL)
    page = (await boss.send(page, '/invite', { email: ' New@Gmail.test ' })).page
    expect(page).toContain('Invite saved.')
    expect(page).toContain('<strong>new@gmail.test</strong>')
    expect(JSON.stringify(await events())).not.toContain('new@gmail.test') // no address in the log

    // a similar address with an accent is another person
    expect((await new Person('néw@gmail.test').open(`${DEMO}/`)).status).toBe(403)
    const fresh = new Person('new@gmail.test')
    expect((await fresh.open(`${DEMO}/`)).page).toContain('You have access to this page.')
    expect(await db.selectFrom('app_invites').selectAll().execute()).toEqual([])
    // now the access belongs to the user, whatever the address is later
    const [row] = await db.selectFrom('app_access').selectAll().execute()
    expect(row?.user_id.equals(await userId(fresh.email))).toBe(true)
  })

  it('gives access at once when the invited address already has an account', async () => {
    const boss = await admin()
    const ala = await person('ala@gmail.test')
    const { page } = await boss.open(PANEL)
    expect((await boss.send(page, '/invite', { email: 'ALA@gmail.test' })).page).toContain('Access given.')
    expect((await ala.open(`${DEMO}/`)).status).toBe(200)
    expect((await boss.send(page, '/invite', { email: 'not an address' })).page).toContain('This is not a valid email address.')
  })

  it('takes invites back, and old invites do not work and are removed', async () => {
    const boss = await admin()
    const { page } = await boss.open(PANEL)
    const invited = (await boss.send(page, '/invite', { email: 'new@gmail.test' })).page
    expect((await boss.send(invited, '/uninvite')).page).toContain('Nobody yet.')
    expect(await db.selectFrom('app_invites').selectAll().execute()).toEqual([])

    const past = new Date(Date.now() - 1000)
    await db.insertInto('app_invites').values([
      { app_id: 'demo', email: 'late@gmail.test', expires_at: past }, { app_id: 'demo', email: 'never@gmail.test', expires_at: past },
    ]).execute()
    expect((await boss.open(PANEL)).page).not.toContain('late@gmail.test')
    expect((await new Person('late@gmail.test').open(`${DEMO}/`)).status).toBe(403)
    await cleanup(db)
    expect(await db.selectFrom('app_invites').selectAll().execute()).toEqual([])
  })

  it('lists and searches users, blocks and unblocks them, but not administrators', async () => {
    const boss = await admin()
    const ala = await person('ala@gmail.test')
    await person('100%@gmail.test')
    const id = uuidToString(await userId(ala.email))
    const bossId = uuidToString(await userId(boss.email))
    const { page } = await boss.open(`${HOME}/admin/users`)
    expect(page).toContain('ala@gmail.test')
    expect(page).not.toContain(`/admin/users/${bossId}/block`)
    const found = (await boss.open(`${HOME}/admin/users?q=${encodeURIComponent('%')}`)).page
    expect(found).toContain('100%@gmail.test')
    expect(found).not.toContain('ala@gmail.test')

    expect((await boss.send(page, `/admin/users/${id}/block`)).page).toContain('blocked')
    expect((await ala.open(`${HOME}/`)).page).toContain('Log in with Google')
    expect((await ala.open(`${HOME}/auth/login`)).status).toBe(403)
    const { csrf = '' } = Browser.form(page, /\/block$/).fields
    expect((await boss.submit(`${HOME}/admin/users/${bossId}/block`, { csrf })).url).toContain('notice=refused')

    const blocked = (await boss.open(`${HOME}/admin/users`)).page
    await boss.send(blocked, `/admin/users/${id}/unblock`)
    expect((await ala.open(`${HOME}/auth/login`)).at).toBe(`${HOME}/`)
    expect((await events()).map((e) => e.event)).toEqual(['user.blocked', 'user.unblocked'])

    // an account that is being deleted stays blocked
    await db.updateTable('users').set({ disabled_at: new Date(), deletion_requested_at: new Date() }).where('id', '=', uuidFromString(id)).execute()
    expect((await boss.submit(`${HOME}/admin/users/${id}/unblock`, { csrf })).url).toContain('notice=notFound')
  })

  describe('name and description', () => {
    const demoRow = () => db.selectFrom('apps').selectAll().where('id', '=', 'demo').executeTakeFirstOrThrow()
    const texts = { name_pl: 'Aplikacja', name_en: 'The app', description_pl: 'Opis po polsku', description_en: 'English text' }
    const changes = async () => (await db.selectFrom('audit_log').select('details').where('event', '=', 'app.changed').orderBy('id').execute())
      .map((e) => (JSON.parse(e.details ?? '') as { changed: string }).changed)
    beforeEach(async () => {
      await db.deleteFrom('apps').where('id', '=', 'pdf').execute()
      await db.updateTable('apps').set({
        name: 'Demo app', description: null, translations: null, listed: true, updated_at: new Date('2027-03-01T12:00:00Z'),
        privacy: JSON.stringify({ pl: 'Opis prywatności aplikacji demo.', en: 'Privacy text of the demo app.' }),
      }).where('id', '=', 'demo').execute()
    })

    it('are changed in both languages, shown on the home page and written to the audit log', async () => {
      const boss = await admin()
      const { page } = await boss.open(PANEL)
      expect(Browser.form(page, /\/texts$/).fields).toMatchObject({ name_pl: 'Demo app', name_en: 'Demo app', description_pl: '', listed: '1' })
      const saved = await boss.send(page, '/texts', { ...texts, description_en: ' English\r\n text ' })
      expect(saved.at).toBe(`${PANEL}?notice=saved`)
      expect(Browser.form(saved.page, /\/texts$/).fields).toMatchObject(texts)
      expect(await demoRow()).toMatchObject({ name: 'Aplikacja', description: 'Opis po polsku', access: 'selected', listed: 1 })
      const home = (await boss.open(`${HOME}/`)).page
      expect(home).toContain('<strong>The app</strong><span class="muted">English text</span>')
      await boss.send(saved.page, '/texts') // nothing changed, so nothing is logged
      await boss.send(saved.page, '/texts', { description_pl: '', description_en: '' })
      expect((await demoRow()).description).toBeNull()
      expect(await changes()).toEqual(['name, description', 'description'])
    })

    it('move the date of the privacy policy only when the policy changes', async () => {
      const boss = await admin()
      const { page } = await boss.open(PANEL)
      const before = (await demoRow()).updated_at
      const { page: next } = await boss.send(page, '/texts', { description_pl: 'Opis', description_en: 'Text' })
      expect((await demoRow()).updated_at).toEqual(before)
      await boss.send(next, '/texts', { name_en: 'Other' })
      expect((await demoRow()).updated_at).not.toEqual(before)
    })

    it('are not saved when they are wrong, and the form keeps what was typed', async () => {
      const boss = await admin()
      const { page } = await boss.open(PANEL)
      for (const bad of [{ name_en: ' ' }, { description_en: '' }, { name_pl: 'x'.repeat(101) }, { description_pl: 'x'.repeat(301) }]) {
        const res = await boss.send(page, '/texts', { ...texts, ...bad })
        expect(res.status, JSON.stringify(bad)).toBe(400)
        expect(res.page).toContain('Not saved. Enter the name in both languages')
      }
      expect((await boss.send(page, '/texts', { ...texts, description_en: '' })).page).toContain('>Opis po polsku</textarea>')
      expect(await demoRow()).toMatchObject({ name: 'Demo app', description: null })
      // the longest texts fit in the request, also with letters that take the most space in it
      const long = { name_pl: 'ł'.repeat(100), name_en: '漢'.repeat(100), description_pl: '漢'.repeat(300), description_en: '漢'.repeat(300) }
      expect((await boss.send(page, '/texts', long)).at).toContain('notice=saved')
      expect(await changes()).toHaveLength(1)
    })

    it('hide an app from the home page, and show it only with a privacy text', async () => {
      const boss = await admin()
      const { page } = await boss.open(PANEL)
      const { csrf = '' } = Browser.form(page, /\/texts$/).fields
      const hidden = await boss.submit(`${PANEL}/texts`, { csrf, name_pl: 'Demo app', name_en: 'Demo app' })
      expect(await hidden.response.text()).toContain('not on the list of apps')
      expect((await boss.open(`${HOME}/`)).page).not.toContain('Demo app')
      await db.updateTable('apps').set({ privacy: null }).where('id', '=', 'demo').execute()
      expect((await boss.send(page, '/texts')).page).toContain('needs a privacy text')
      expect((await demoRow()).listed).toBe(0)
      await db.updateTable('apps').set({ privacy: '{"pl":"x","en":"x"}' }).where('id', '=', 'demo').execute()
      await boss.send(page, '/texts')
      expect((await demoRow()).listed).toBe(1)
      expect(await changes()).toEqual(['unlisted', 'listed'])
    })

    it('can be changed for an app without login, but its access cannot', async () => {
      await saveApp(db, parseAppSpec(JSON.stringify({
        id: 'pdf', name: 'PDF', url: 'https://pdf.test/', login: false, privacy: { pl: 'PDF działa w przeglądarce.', en: 'PDF works in the browser.' },
      })))
      const boss = await admin()
      expect((await boss.open(`${HOME}/admin/apps`)).page).toContain('href="/admin/apps/pdf"')
      const { page } = await boss.open(`${HOME}/admin/apps/pdf`)
      expect(page).not.toContain('/admin/apps/pdf/access')
      expect((await boss.send(page, '/texts', texts)).at).toContain('notice=saved')
      const { csrf = '' } = Browser.form(page, /\/texts$/).fields
      expect((await boss.submit(`${HOME}/admin/apps/pdf/access`, { csrf, access: 'admins' })).url).toContain('notice=refused')
      expect(await db.selectFrom('apps').selectAll().where('id', '=', 'pdf').executeTakeFirstOrThrow()).toMatchObject({ name: 'Aplikacja', access: 'everyone' })
      await db.deleteFrom('apps').where('id', '=', 'pdf').execute()
    })

    it('need the token, are escaped, and cannot be changed for the home page', async () => {
      const boss = await admin()
      expect((await boss.submit(`${PANEL}/texts`, texts)).response.status).toBe(403)
      const { page } = await boss.open(PANEL)
      const evil = '</textarea><script>x</script>'
      const res = await boss.send(page, '/texts', { ...texts, name_en: '"><script>x', description_en: evil })
      expect(res.at).toContain('notice=saved')
      expect(res.page).not.toContain('<script>x')
      expect((await boss.open(`${HOME}/`)).page).not.toContain('<script>x')
      const { csrf = '' } = Browser.form(page, /\/texts$/).fields
      expect((await boss.submit(`${HOME}/admin/apps/home/texts`, { csrf, ...texts })).url).toBe(`${HOME}/admin/apps`)
      expect((await db.selectFrom('apps').select('name').where('id', '=', 'home').executeTakeFirstOrThrow()).name).toBe('pepelke.com')
    })
  })

  it('escapes names of users', async () => {
    const boss = await admin()
    await person('ala@gmail.test')
    await db.updateTable('users').set({ name: '<script>x</script>' }).where('email', '=', 'ala@gmail.test').execute()
    for (const url of [PANEL, `${HOME}/admin/users`]) expect((await boss.open(url)).page).not.toContain('<script>x')
  })
})

describe('test page settings', () => {
  it('work only with a local hub', () => {
    const env = { ISSUER: 'http://localhost:3000', DEMO_CLIENT_KEY: '{}', DEMO_COOKIE_SECRET: 'x' }
    expect(demoConfigFromEnv(env)).toMatchObject({ port: 3002, baseUrl: 'http://localhost:3002' })
    expect(() => demoConfigFromEnv({ ...env, ISSUER: 'https://konto.pepelke.com' })).toThrow('only with a local hub')
    expect(() => demoConfigFromEnv({ ...env, DEMO_URL: 'https://demo.pepelke.com' })).toThrow('only with a local hub')
  })
})
