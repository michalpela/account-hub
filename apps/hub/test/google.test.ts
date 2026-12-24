import { uuidFromString, type Db } from '@account-hub/db'
import * as client from 'openid-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { GOOGLE } from './fake-google.ts'
import {
  Browser, freshDb, insertClient, ISSUER, rpConfig, startHub, startLogin, type TestClient, type TestHub,
} from './helpers.ts'

let db: Db
let hub: TestHub
let c: TestClient
let config: client.Configuration

const google = () => {
  if (!hub.google) throw new Error('fake Google missing')
  return hub.google
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})

beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'user_apps', 'users', 'apps'] as const) await db.deleteFrom(table).execute()
  google().profile = { sub: '1001', email: 'Ala@Gmail.test', email_verified: true, name: 'Ala Kowalska', given_name: 'Ala', picture: 'https://img.test/a.png' }
  google().authorizationRequests = []
  c = await insertClient(db)
  config = await rpConfig(hub, c)
})

/** Starts a login in the project and lets the browser go through the hub and the fake Google. */
async function loginThroughGoogle(browser: Browser, extra: Record<string, string> = {}) {
  const start = await startLogin(config, c, 'openid profile email', extra)
  const result = await browser.follow(start.url)
  return { start, ...result }
}

async function idToken(browser = new Browser(hub), extra: Record<string, string> = {}) {
  const { start, url } = await loginThroughGoogle(browser, extra)
  const tokens = await client.authorizationCodeGrant(config, new URL(url), {
    pkceCodeVerifier: start.verifier, expectedState: start.state, expectedNonce: start.nonce,
  })
  return tokens.claims()
}

describe('Google login', () => {
  it('sends the user to Google with PKCE, state, nonce and the hub callback', async () => {
    await loginThroughGoogle(new Browser(hub))
    const q = google().authorizationRequests[0]
    expect(q?.get('client_id')).toBe(hub.config.google.clientId)
    expect(q?.get('redirect_uri')).toBe(`${ISSUER}/auth/google/callback`)
    expect(q?.get('response_type')).toBe('code')
    expect(q?.get('scope')).toBe('openid email profile')
    expect(q?.get('code_challenge_method')).toBe('S256')
    expect(q?.get('code_challenge')).toMatch(/^[\w-]{43}$/)
    expect(q?.get('state')).toMatch(/^[\w-]{20,}$/)
    expect(q?.get('nonce')).toMatch(/^[\w-]{20,}$/)
    expect(q?.get('prompt')).toBe('select_account')
  })

  it('creates a user on the first login and gives the project its hub id', async () => {
    const claims = await idToken(new Browser(hub, { 'accept-language': 'pl-PL,pl;q=0.9,en;q=0.8' }))
    const user = await db.selectFrom('users').selectAll().executeTakeFirstOrThrow()
    expect(claims).toMatchObject({ sub: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown, email: 'ala@gmail.test', name: 'Ala Kowalska', given_name: 'Ala', locale: 'pl' })
    expect(uuidFromString(claims?.sub ?? '').equals(user.id)).toBe(true)
    expect(user).toMatchObject({ google_sub: '1001', email: 'ala@gmail.test', locale: 'pl', picture_url: 'https://img.test/a.png' })
    expect(user.last_login_at).toBeInstanceOf(Date)
    expect(JSON.stringify(claims)).not.toContain('1001') // Google's sub never leaves the hub
  })

  it('finds the same user again and updates the profile from Google', async () => {
    const first = await idToken()
    google().profile = { ...google().profile, name: 'Ala Nowak', email: 'ala.nowak@gmail.test' }
    const second = await idToken()
    expect(second?.sub).toBe(first?.sub)
    expect(second).toMatchObject({ name: 'Ala Nowak', email: 'ala.nowak@gmail.test' })
    expect(await db.selectFrom('users').select('id').execute()).toHaveLength(1)
  })

  it('takes the first language from ui_locales, then the browser, then English', async () => {
    expect((await idToken(new Browser(hub, { 'accept-language': 'pl' }), { ui_locales: 'en' }))?.['locale']).toBe('en')
    await db.deleteFrom('users').execute()
    expect((await idToken(new Browser(hub, { 'accept-language': 'de-DE' })))?.['locale']).toBe('en')
  })

  it('keeps the language chosen by the user on later logins', async () => {
    await idToken(new Browser(hub, { 'accept-language': 'pl' }))
    await db.updateTable('users').set({ locale: 'en' }).execute()
    expect((await idToken(new Browser(hub, { 'accept-language': 'pl' })))?.['locale']).toBe('en')
  })

  it('refuses a Google account without a verified email', async () => {
    google().profile = { ...google().profile, email_verified: false }
    const { url, response } = await loginThroughGoogle(new Browser(hub, { 'accept-language': 'pl' }))
    expect(url).toContain('/google?')
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('nie ma potwierdzonego adresu e-mail')
    expect(await db.selectFrom('users').select('id').execute()).toEqual([])
  })

  it('refuses a blocked account', async () => {
    await idToken()
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    const { response } = await loginThroughGoogle(new Browser(hub))
    expect(response.status).toBe(403)
    const text = await response.text()
    expect(text).toContain('deleted or blocked')
    expect(text).not.toContain('Try again')
  })

  it('says that an account being deleted can be made again in a few minutes', async () => {
    await idToken()
    await db.updateTable('users').set({ disabled_at: new Date(), deletion_requested_at: new Date() }).execute()
    const { response } = await loginThroughGoogle(new Browser(hub))
    expect(response.status).toBe(403)
    const text = await response.text()
    expect(text).toContain('Your account is being deleted')
    expect(text).toContain('Try again')
  })

  for (const [what, tamper] of [
    ['a wrong nonce', { nonce: 'other-nonce' }],
    ['another audience', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.test' }],
  ] as const) {
    it(`refuses an ID token from Google with ${what}`, async () => {
      google().tamperNext = tamper
      const { response } = await loginThroughGoogle(new Browser(hub))
      expect(response.status).toBe(400)
      expect(await response.text()).toContain('could not confirm your Google login')
      expect(await db.selectFrom('users').select('id').execute()).toEqual([])
    })
  }

  it('lets the user cancel on Google and go back to the project with access_denied', async () => {
    google().denyNext = true
    const browser = new Browser(hub, { 'accept-language': 'pl' })
    const { url, response } = await loginThroughGoogle(browser)
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('Logowanie przerwane')
    const form = Browser.form(body, /\/abort$/)
    expect(form.fields['csrf']).toMatch(/^[\w-]{43}$/)
    const back = await browser.submit(new URL(form.action, url).href, form.fields)
    const callback = new URL(back.url)
    expect(callback.origin + callback.pathname).toBe(c.redirectUri)
    expect(callback.searchParams.get('error')).toBe('access_denied')
  })

  it('accepts each Google callback only once', async () => {
    const browser = new Browser(hub)
    await loginThroughGoogle(browser)
    const callback = google().authorizationRequests[0]
    const replay = `${ISSUER}/auth/google/callback?state=${callback?.get('state') ?? ''}&code=x`
    const { response } = await browser.follow(replay)
    expect(response.status).toBe(400)
  })

  it('refuses a Google callback opened in another browser (login CSRF)', async () => {
    // the attacker starts a login and stops before Google; then the victim opens the callback link
    const attacker = new Browser({ ...hub, routes: { [ISSUER]: hub.fetch } })
    const start = await startLogin(config, c)
    const googleUrl = new URL((await attacker.follow(start.url)).url)
    expect(googleUrl.origin).toBe(GOOGLE)
    const link = `${ISSUER}/auth/google/callback?state=${googleUrl.searchParams.get('state') ?? ''}&code=attacker-code`
    const { url, response } = await new Browser(hub).follow(link)
    expect(url).toContain('/google?')
    expect(response.status).toBe(400)
    expect(await db.selectFrom('users').select('id').execute()).toEqual([])
  })

  it('leaves no Google login rows behind after a login', async () => {
    await idToken()
    expect(await db.selectFrom('google_logins').select('state_hash').execute()).toEqual([])
  })

  it('serves the stylesheet with a long cache time', async () => {
    const page = await (await new Browser(hub).follow(`${ISSUER}/auth/google/callback?state=x`)).response.text()
    const href = /href="(\/assets\/style-[0-9a-f]+\.css)"/.exec(page)?.[1]
    expect(href).toBeDefined()
    const css = await hub.fetch(`${ISSUER}${href ?? ''}`)
    expect(css.headers.get('content-type')).toMatch(/text\/css/)
    expect(css.headers.get('cache-control')).toContain('immutable')
  })

  it('uses the theme picked on the home page', async () => {
    const res = await hub.fetch(`${ISSUER}/auth/google/callback?state=x`, { headers: { cookie: 'theme=dark' } })
    const page = await res.text()
    expect(page).toContain('<html lang="en" data-theme="dark">')
    expect(page).toContain('<meta name="theme-color" content="#1b1d23">')
    const odd = await (await hub.fetch(`${ISSUER}/auth/google/callback?state=x`, { headers: { cookie: 'theme="><script>' } })).text()
    expect(odd).toContain('<html lang="en">')
  })

  it('shows the logo and serves the icons', async () => {
    const page = await (await new Browser(hub).follow(`${ISSUER}/auth/google/callback?state=x`)).response.text()
    expect(page).toContain('<img class="logo on-light" src="/img/logo-light.svg" alt="pepelke.com account"')
    expect(page).toContain('<img class="logo on-dark" src="/img/logo-dark.svg" alt="pepelke.com account"')
    expect(page).toContain('<link rel="icon" href="/favicon.ico" sizes="48x48">')
    for (const [path, type] of [['/favicon.ico', 'image/x-icon'], ['/img/logo-dark.svg', 'image/svg+xml'], ['/site.webmanifest', 'application/manifest+json']] as const) {
      const res = await hub.fetch(ISSUER + path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type'), path).toContain(type)
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=86400')
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
    }
  })
})
