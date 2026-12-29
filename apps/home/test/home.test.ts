import { createHash } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { uuidFromString, type Db } from '@account-hub/db'
import { AUTOSUBMIT_SCRIPT, silentLogger } from '@account-hub/web'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../../hub/src/apps.ts'
import { saveIcon } from '../../hub/src/icons.ts'
import { proxyFetch } from '../../hub/test/fake-google.ts'
import { Browser, freshDb, ISSUER, pngOf, startHub, type TestHub } from '../../hub/test/helpers.ts'
import { createHomeApp } from '../src/app.ts'
import { homeConfigFromEnv } from '../src/config.ts'

const HOME = 'https://home.test'

let db: Db
let hub: TestHub
let server: Server
let homeFetch: typeof fetch
let config: ReturnType<typeof homeConfigFromEnv>

const google = () => {
  if (!hub.google) throw new Error('fake Google missing')
  return hub.google
}

async function addListedApp(id: string, name: string, listed = true) {
  const { publicJwk } = await generateAppKey(id)
  await saveApp(db, parseAppSpec(JSON.stringify({
    id, name, description: `${name} description`, url: `https://${id}.test/`,
    redirect_uris: [`https://${id}.test/auth/callback`], jwks: { keys: [publicJwk] }, listed,
    privacy: { pl: `${name} przechowuje wpisy testowe.\n\nDrugi akapit.`, en: `${name} stores test entries.` },
  })))
}

const addNoLoginApp = (id: string, name: string, listed = true) => saveApp(db, parseAppSpec(JSON.stringify({
  id, name, description: `${name} description`, url: `https://${id}.test/`, login: false, listed,
  privacy: { pl: `${name} działa w przeglądarce.`, en: `${name} works in the browser.` },
})))

/** The order of the given texts in a page; each must be there exactly once. */
const inOrder = (page: string, ...texts: string[]) => {
  for (const part of texts) expect(page.split(part), part).toHaveLength(2)
  const found = texts.map((part) => page.indexOf(part))
  expect(found).toEqual([...found].sort((a, b) => a - b))
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)
  const { privateJwk, publicJwk } = await generateAppKey('home')
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'home', name: 'pepelke.com', url: `${HOME}/`, redirect_uris: [`${HOME}/auth/callback`],
    post_logout_redirect_uris: [`${HOME}/`], jwks: { keys: [publicJwk] }, listed: false,
  })))
  config = homeConfigFromEnv({
    HOME_URL: HOME, ISSUER, DB_NAME: 'account_hub_test', DB_USER: 'hub', DB_PASSWORD: 'hub-local-only',
    HOME_CLIENT_KEY: JSON.stringify(privateJwk), HOME_COOKIE_SECRET: 'home-cookie-secret-home-cookie-secret',
    PRIVACY_CONTROLLER: 'Test Controller', PRIVACY_EMAIL: 'privacy@example.test',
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
  google().profile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala <b>Kowalska</b>', given_name: 'Ala<i>' }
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
    expect(page).toContain('<a href="/" class="brand"><img class="logo on-light"')
    expect(page).toContain('<button type="submit" name="theme" value="dark" class="to-dark"')
    expect(page).toContain(`<meta property="og:image" content="${HOME}/og-image.png">`)
    const og = await browser().request(`${HOME}/og-image.png`)
    expect(og.status).toBe(200)
    expect(og.headers.get('content-type')).toBe('image/png')
  })

  it('greets an account without a first name from Google by the first word of the name', async () => {
    const b = await loggedIn()
    await db.updateTable('users').set({ given_name: null }).execute()
    expect(await text(b, `${HOME}/`)).toContain('<h1>Cześć, Ala</h1>')
  })

  it('logs in and shows the user apps and the other available apps', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addListedApp('slots', 'Slots')
    const b = await loggedIn()
    const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
    await db.insertInto('user_apps').values({ user_id: user.id, app_id: 'slots' }).execute()
    const page = await text(b, `${HOME}/`)
    expect(page).toContain('<h1>Cześć, Ala&lt;i&gt;</h1>') // only the first name, escaped
    const [mine = '', available = ''] = page.split('Dostępne aplikacje')
    expect(mine).toContain('Slots')
    expect(mine).not.toContain('Rozliczka')
    expect(available).toContain('Rozliczka')
    expect(available).not.toContain('Slots')
  })

  it('shows visitors the apps without login between the login button and the available apps', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addNoLoginApp('pdf', 'PDF')
    await addNoLoginApp('secret', 'Secret', false)
    const page = await text(browser(), `${HOME}/`)
    inOrder(page, 'Zaloguj się przez Google', '<h2>Aplikacje niewymagające logowania</h2>', '<strong>PDF</strong>', '<h2>Dostępne aplikacje</h2>', '<strong>Rozliczka</strong>')
    expect(page).not.toContain('Secret')
    const english = await text(browser({ 'accept-language': 'en' }), `${HOME}/`)
    inOrder(english, 'Log in with Google', '<h2>Apps that need no login</h2>', '<h2>Available apps</h2>')
    expect(english).toContain('>opens in a new tab</small>')
  })

  it('shows logged in users the apps without login below the other apps', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addListedApp('slots', 'Slots')
    await addNoLoginApp('pdf', 'PDF')
    const b = await loggedIn()
    const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()
    // a member row of an app without login should not exist; it must not show the app twice
    await db.insertInto('user_apps').values([{ user_id: user.id, app_id: 'slots' }, { user_id: user.id, app_id: 'pdf' }]).execute()
    inOrder(await text(b, `${HOME}/`), '<h2>Twoje aplikacje</h2>', '<strong>Slots</strong>', '<h2>Dostępne aplikacje</h2>', '<strong>Rozliczka</strong>',
      '<h2>Aplikacje niewymagające logowania</h2>', '<strong>PDF</strong>')
  })

  it('opens only the apps without login in a new tab, and says so', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addNoLoginApp('pdf', 'PDF')
    const page = await text(browser(), `${HOME}/`)
    expect(page).toContain('<a class="button" href="https://pdf.test/" target="_blank" rel="noopener" aria-describedby="new-tab-pdf">Otwórz <span class="arrow" aria-hidden="true">↗')
    expect(page).toContain('<small id="new-tab-pdf">otwiera się w nowej karcie</small>')
    expect(page).toContain('<a class="button secondary" href="https://rozliczka.test/">Zacznij korzystać</a>')
    expect(page.match(/target="_blank"/g)).toHaveLength(1)
  })

  it('links the apps without login to their part of the privacy policy', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addNoLoginApp('pdf', 'PDF <x>')
    const b = browser()
    const page = await text(b, `${HOME}/`)
    expect(page).toContain('<a class="privacy" href="/prywatnosc#app-pdf" aria-label="Prywatność: PDF &lt;x&gt;">Prywatność</a>')
    expect(page.match(/#app-/g)).toHaveLength(1)
    expect(await text(b, `${HOME}/prywatnosc`)).toContain('<section id="app-pdf">')
    expect(await text(browser({ 'accept-language': 'en' }), `${HOME}/`)).toContain('aria-label="Privacy: PDF &lt;x&gt;">Privacy</a>')
  })

  it('shows the icon of an app from our own address, or the first letter of its name', async () => {
    await addNoLoginApp('pdf', 'PDF')
    await addListedApp('slots', 'żetony')
    await saveIcon(db, 'pdf', 'https://pdf.test/icon.png', { fetch: () => Promise.resolve(new Response(new Uint8Array(pngOf(192)))) })
    const page = await text(browser(), `${HOME}/`)
    expect(page).toContain('<span class="app-icon" aria-hidden="true">Ż</span>')
    const src = /<img class="app-icon" src="(\/app-icons\/[0-9a-f]{32}\.png)" alt=""/.exec(page)?.[1] ?? ''
    const icon = await browser().request(`${HOME}${src}`)
    expect([icon.status, icon.headers.get('content-type'), icon.headers.get('cache-control')]).toEqual([200, 'image/png', 'public, max-age=31536000, immutable'])
    expect(Buffer.from(await icon.arrayBuffer())).toEqual(pngOf(192))
    expect((await browser().request(`${HOME}/app-icons/${'0'.repeat(32)}.png`)).status).toBe(404)
  })

  it('leaves out the section when there are no apps without login', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    expect(await text(browser(), `${HOME}/`)).not.toContain('niewymagające logowania')
    expect(await text(await loggedIn(), `${HOME}/`)).not.toContain('niewymagające logowania')
  })

  it('shows app names and descriptions in the page language, sorted by the name in that language', async () => {
    const add = (id: string, name: object, login: boolean, description: object | string) => saveApp(db, parseAppSpec(JSON.stringify({
      id, name, description, url: `https://${id}.test/`, login,
      privacy: { pl: 'Tekst o prywatności aplikacji.', en: 'The privacy text of the app.' },
      ...(login ? { redirect_uris: [`https://${id}.test/cb`], jwks: { keys: [appKey] } } : {}),
    })))
    const appKey = (await generateAppKey('any')).publicJwk
    await add('notes', { pl: 'Łatwe notatki', en: 'Notes' }, true, { pl: 'Polski opis', en: 'English description' })
    await add('chess', { pl: 'Szachy', en: 'Chess' }, true, 'One text')
    await add('pdf', { pl: 'Narzędzia <PDF>', en: '<PDF> tools' }, false, { pl: 'Łączenie', en: 'Merging' })
    const b = await loggedIn()
    const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow()

    const polish = await text(b, `${HOME}/`)
    inOrder(polish, '<strong>Łatwe notatki</strong>', '<strong>Szachy</strong>', '<strong>Narzędzia &lt;PDF&gt;</strong>')
    for (const part of ['Polski opis', 'One text', 'Łączenie', 'aria-label="Prywatność: Narzędzia &lt;PDF&gt;"']) expect(polish).toContain(part)
    for (const part of ['English description', 'Merging', 'tools']) expect(polish).not.toContain(part)
    inOrder(await text(b, `${HOME}/prywatnosc`), '>Łatwe notatki</a></h3>', '>Szachy</a></h3>', '>Narzędzia &lt;PDF&gt; <span')

    // the language of the account, also for "your apps" and the list on the account deletion page
    await db.updateTable('users').set({ locale: 'en' }).execute()
    await db.insertInto('user_apps').values({ user_id: user.id, app_id: 'notes' }).execute()
    const english = await text(b, `${HOME}/`)
    inOrder(english, 'Your apps', '<strong>Notes</strong>', 'Available apps', '<strong>Chess</strong>', '<strong>&lt;PDF&gt; tools</strong>')
    for (const part of ['English description', 'One text', 'Merging']) expect(english).toContain(part)
    inOrder(await text(b, `${HOME}/privacy`), '>Chess</a></h3>', '>Notes</a></h3>', '>&lt;PDF&gt; tools <span')
    expect(await text(b, `${HOME}/settings/delete`)).toContain('<li>Notes</li>')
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

describe('privacy policy', () => {
  it('names the controller and contact, lists the apps and is linked from every page', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await db.updateTable('apps').set({ updated_at: new Date('2026-01-01T00:00:00Z') }).execute()
    const page = await text(browser(), `${HOME}/prywatnosc`)
    expect(page).toContain('Polityka prywatności')
    expect(page).toContain('Administratorem Twoich danych osobowych jest Test Controller.')
    expect(page).toContain('<a href="mailto:privacy@example.test">privacy@example.test</a>')
    expect(page).toContain('Dziennik zdarzeń: 90 dni.')
    expect(page).toContain('27 grudnia 2026')
    expect(page).toContain('<section id="app-rozliczka"><h3><a href="https://rozliczka.test/">Rozliczka</a></h3>')
    expect(page).toContain('<p>Rozliczka przechowuje wpisy testowe.</p>')
    expect(page).toContain('<p>Drugi akapit.</p>')
    for (const path of ['/', '/nope', '/prywatnosc']) {
      expect(await text(browser(), `${HOME}${path}`), path).toContain('<footer><a href="/prywatnosc">Polityka prywatności</a><span class="sep" aria-hidden="true">·</span><span class="copyright">© ' + String(new Date().getUTCFullYear()) + ' <img class="logo on-light"')
    }
  })

  it('describes the apps without login in their own part', async () => {
    const accountApps = 'Z konta pepelke.com korzystają poniższe aplikacje.'
    const noLogin = 'Te aplikacje nie korzystają z konta pepelke.com.'
    await addNoLoginApp('pdf', 'PDF')
    const only = await text(browser(), `${HOME}/prywatnosc`)
    inOrder(only, '<h2>Aplikacje niewymagające logowania</h2>', noLogin, '<section id="app-pdf">', '<p>PDF działa w przeglądarce.</p>')
    expect(only).not.toContain(accountApps)
    expect(only).not.toContain('Na razie nie ma aplikacji.')
    await addListedApp('rozliczka', 'Rozliczka')
    inOrder(await text(browser(), `${HOME}/prywatnosc`), '<h2>Aplikacje</h2>', accountApps, '<section id="app-rozliczka">', noLogin, '<section id="app-pdf">')
    await db.deleteFrom('apps').where('id', '!=', 'home').execute()
    const none = await text(browser(), `${HOME}/prywatnosc`)
    inOrder(none, '<h2>Aplikacje</h2>', 'Na razie nie ma aplikacji.')
    expect(none).not.toContain(noLogin)
  })

  it('opens only the apps without login in a new tab, and says so', async () => {
    await addListedApp('rozliczka', 'Rozliczka')
    await addNoLoginApp('pdf', 'PDF')
    const page = await text(browser(), `${HOME}/prywatnosc`)
    expect(page).toContain('<h3><a href="https://pdf.test/" target="_blank" rel="noopener">PDF <span role="img" aria-label="otwiera się w nowej karcie" title="otwiera się w nowej karcie">↗')
    expect(page).toContain('<h3><a href="https://rozliczka.test/">Rozliczka</a></h3>')
    expect(page.match(/target="_blank"/g)).toHaveLength(1)
  })

  it('is in English at /privacy for English browsers', async () => {
    const page = await text(browser({ 'accept-language': 'en' }), `${HOME}/privacy`)
    expect(page).toContain('The controller of your personal data is Test Controller.')
    expect(page).toContain('December 27, 2026')
  })

  it('shows the app text in the page language and dates the policy by the newest app change', async () => {
    await addListedApp('slots', 'Slots')
    await db.updateTable('apps').set({ updated_at: new Date('2027-03-01T12:00:00Z') }).execute()
    const page = await text(browser({ 'accept-language': 'en' }), `${HOME}/privacy`)
    expect(page).toContain('<p>Slots stores test entries.</p>')
    expect(page).not.toContain('przechowuje')
    expect(page).toContain('March 1, 2027')
  })

  it('refuses to start without the controller and contact', () => {
    expect(() => homeConfigFromEnv({
      HOME_URL: HOME, ISSUER, DB_NAME: 'x', DB_USER: 'x', DB_PASSWORD: 'x', HOME_CLIENT_KEY: '{}',
      HOME_COOKIE_SECRET: 'x'.repeat(32), PRIVACY_CONTROLLER: 'A', PRIVACY_EMAIL: 'not an email',
    })).toThrow('PRIVACY_EMAIL')
  })
})

describe('theme button', () => {
  it('saves the picked theme and goes back to the same page', async () => {
    const b = browser()
    const res = await b.request(`${HOME}/theme`, {
      method: 'POST', redirect: 'manual', body: 'theme=dark',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: HOME, referer: `${HOME}/prywatnosc` },
    })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/prywatnosc')
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie.startsWith('theme=dark;')).toBe(true)
    for (const part of ['Max-Age=31536000', 'Domain=home.test', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(cookie).toContain(part)
    expect(await text(b, `${HOME}/`)).toContain('<html lang="pl" data-theme="dark">')
  })

  it('ignores other values, foreign pages and posts from other sites', async () => {
    const post = (body: string, headers: Record<string, string>) => browser().request(`${HOME}/theme`, {
      method: 'POST', redirect: 'manual', body, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    })
    const odd = await post('theme=blue', { origin: HOME, referer: 'https://evil.test/x' })
    expect(odd.status).toBe(303)
    expect(odd.headers.get('location')).toBe('/')
    expect(odd.headers.get('set-cookie')).toBeNull()
    expect((await post('theme=dark', { origin: 'https://evil.test' })).status).toBe(403)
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
    expect(after).toContain('<p class="notice success" role="status">Saved.</p>')
    expect((await db.selectFrom('users').select('locale').executeTakeFirstOrThrow()).locale).toBe('en')
  })

  it('refuse a language change from another site, without the token or with an unknown language', async () => {
    const b = await loggedIn()
    const form = Browser.form(await text(b, `${HOME}/settings`), /\/settings\/language$/)
    const target = `${HOME}${form.action}`
    expect((await b.submit(target, { ...form.fields, locale: 'en' }, 'https://evil.test')).response.status).toBe(403)
    expect((await b.submit(target, { locale: 'en' })).response.status).toBe(403)
    expect((await b.submit(target, { ...form.fields, csrf: 'x'.repeat(43), locale: 'en' })).response.status).toBe(403)
    const bad = (await b.submit(target, { ...form.fields, locale: 'xx' })).response
    expect(bad.status).toBe(400)
    expect(await bad.text()).toContain('<p class="notice error" role="alert">Nie udało się zapisać zmian. Spróbuj ponownie.</p>')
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
    expect(new URL(url).searchParams.get('id_token_hint')).toMatch(/^ey/)
    // the hub does not ask: the page sends its own form (here the test sends it, as the script would)
    const page = await response.text()
    expect(page).toContain('Wylogowywanie…')
    expect(page).toContain('data-autosubmit')
    // the CSP allows exactly this script by its hash
    expect(page).toContain(`<script>${AUTOSUBMIT_SCRIPT}</script>`)
    expect(response.headers.get('content-security-policy')).toContain(`'sha256-${createHash('sha256').update(AUTOSUBMIT_SCRIPT).digest('base64')}'`)
    expect(page).not.toContain('Nie wylogowuj')
    const confirm = Browser.form(page, /\/session\/end\/confirm$/)
    expect(confirm.fields['logout']).toBe('yes')
    const done = await b.submit(new URL(confirm.action, ISSUER).href, confirm.fields)
    expect(done.url).toBe(`${HOME}/`)
    expect(await done.response.text()).toContain('Zaloguj się przez Google')
    expect(b.cookie('__Host-hub_session')).toBeUndefined()
    expect(b.cookie('__Host-session')).toBeUndefined()
    expect(await db.selectFrom('hub_sessions').select('sub').execute()).toEqual([])
  })

  it('asks first when the logout link does not carry the ID token (e.g. a link on another site)', async () => {
    const b = await loggedIn()
    const url = `${ISSUER}/session/end?client_id=home&post_logout_redirect_uri=${encodeURIComponent(`${HOME}/`)}`
    const page = await (await b.request(url)).text()
    expect(page).toContain('Nie wylogowuj')
    expect(page).not.toContain('data-autosubmit')
    expect(b.cookie('__Host-hub_session')).toBeDefined()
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

describe('flood limit', () => {
  it('shows a translated page after too many requests from one address', async () => {
    const { app } = createHomeApp({ config, db, log: silentLogger, fetch: hub.fetch, floodLimit: 2 })
    const limited: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
    })
    try {
      const get = proxyFetch(HOME, (limited.address() as AddressInfo).port)
      const statuses = []
      for (let i = 0; i < 2; i++) statuses.push((await get(`${HOME}/health`)).status)
      const blocked = await get(`${HOME}/`, { headers: { 'accept-language': 'pl' } })
      expect([...statuses, blocked.status]).toEqual([200, 200, 429])
      expect(await blocked.text()).toContain('Za dużo prób')
    } finally {
      await new Promise((resolve) => { limited.close(resolve) })
    }
  })
})
