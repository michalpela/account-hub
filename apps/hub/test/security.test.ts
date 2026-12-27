import { createHash } from 'node:crypto'
import { uuidToString, type Db } from '@account-hub/db'
import { AUTOSUBMIT_SCRIPT, createLogger } from '@account-hub/web'
import * as client from 'openid-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hit } from '../src/rate-limit.ts'
import {
  Browser, CLIENT_IP, eventually, freshDb, insertClient, ISSUER, rpConfig, startHub, startLogin,
  type TestClient, type TestHub,
} from './helpers.ts'

let db: Db
let hub: TestHub
let c: TestClient
let config: client.Configuration
const logLines: string[] = []

const google = () => {
  if (!hub.google) throw new Error('fake Google missing')
  return hub.google
}

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db, undefined, {
    authorize: { limit: 5, windowSeconds: 600 },
    login: { limit: 5, windowSeconds: 600 },
    token: { limit: 5, windowSeconds: 600 },
    api: { limit: 5, windowSeconds: 600 },
    access: { limit: 5, windowSeconds: 600 },
  }, createLogger((line) => { logLines.push(line) }))
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})

beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'rate_limits', 'audit_log', 'user_apps', 'users', 'apps'] as const) {
    await db.deleteFrom(table).execute()
  }
  logLines.length = 0
  google().profile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala' }
  c = await insertClient(db)
  config = await rpConfig(hub, c)
})

async function fullLogin(browser = new Browser(hub), extra: Record<string, string> = {}) {
  const start = await startLogin(config, c, 'openid profile email', extra)
  const { url } = await browser.follow(start.url)
  const tokens = await client.authorizationCodeGrant(config, new URL(url), {
    pkceCodeVerifier: start.verifier, expectedState: start.state, expectedNonce: start.nonce,
  })
  return { browser, claims: tokens.claims(), url }
}

describe('security headers', () => {
  it('are sent on hub pages and on provider responses', async () => {
    for (const path of ['/auth/google/callback?state=x', '/.well-known/openid-configuration', '/health']) {
      const response = await hub.fetch(ISSUER + path)
      const h = response.headers
      expect(h.get('content-security-policy'), path).toBe(
        `default-src 'none'; script-src 'sha256-${createHash('sha256').update(AUTOSUBMIT_SCRIPT).digest('base64')}'; style-src 'self'; img-src 'self'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'`,
      )
      expect(h.get('strict-transport-security'), path).toBe('max-age=31536000; includeSubDomains')
      expect(h.get('x-content-type-options'), path).toBe('nosniff')
      expect(h.get('x-frame-options'), path).toBe('DENY')
      expect(h.get('referrer-policy'), path).toBe('same-origin')
      expect(h.get('cross-origin-opener-policy'), path).toBe('same-origin')
      expect(h.get('x-powered-by'), path).toBeNull()
    }
  })

  it('stop browsers from caching pages', async () => {
    const response = await hub.fetch(`${ISSUER}/auth/google/callback?state=x`)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})

describe('forms', () => {
  async function cancelledPage() {
    google().denyNext = true
    const browser = new Browser(hub)
    const start = await startLogin(config, c)
    const { url, response } = await browser.follow(start.url)
    return { browser, url, form: Browser.form(await response.text(), /\/abort$/) }
  }

  it('reject a post from another site', async () => {
    const { browser, url, form } = await cancelledPage()
    const { response } = await browser.submit(new URL(form.action, url).href, form.fields, 'https://evil.test')
    expect(response.status).toBe(403)
  })

  it('reject a post without the CSRF token or with a token of another login', async () => {
    const { browser, url, form } = await cancelledPage()
    const other = await cancelledPage()
    const target = new URL(form.action, url).href
    expect((await browser.submit(target, {})).response.status).toBe(403)
    expect((await browser.submit(target, other.form.fields)).response.status).toBe(403)
    expect((await browser.submit(target, form.fields)).response.status).toBe(303)
  })
})

describe('rate limits', () => {
  it('answer 429 with Retry-After after too many login starts from one address', async () => {
    const statuses: number[] = []
    let last: Response | undefined
    for (let i = 0; i < 7; i++) {
      const start = await startLogin(config, c)
      last = await new Browser(hub).request(start.url)
      statuses.push(last.status)
    }
    expect(statuses.slice(0, 5).every((s) => s === 303)).toBe(true)
    expect(statuses.slice(5)).toEqual([429, 429])
    expect(Number(last?.headers.get('retry-after'))).toBeGreaterThan(0)
    const rows = await eventually(async () => {
      const r = await db.selectFrom('audit_log').selectAll().where('event', '=', 'rate_limited').execute()
      expect(r).toHaveLength(1)
      return r
    })
    expect(rows[0]).toMatchObject({ ip: CLIENT_IP, details: '{"limit":"authorize"}' })
  })

  it('count the address added by the proxy, not one sent by the client', async () => {
    const start = await startLogin(config, c)
    await new Browser(hub, { 'x-forwarded-for': '198.51.100.66' }).request(start.url)
    const buckets = await db.selectFrom('rate_limits').select('bucket').execute()
    expect(buckets.map((b) => b.bucket)).toEqual([`authorize:${CLIENT_IP}`])
  })

  it('start counting again when the window ends', async () => {
    const limit = { limit: 1, windowSeconds: 60 }
    const now = new Date('2026-12-23T10:00:00Z')
    expect((await hit(db, 'test:a', limit, now)).hits).toBe(1)
    expect((await hit(db, 'test:a', limit, new Date(now.getTime() + 30_000))).hits).toBe(2)
    expect((await hit(db, 'test:a', limit, new Date(now.getTime() + 61_000))).hits).toBe(1)
  })
})

describe('audit log', () => {
  it('records the new user, the login and the token, with the app and address', async () => {
    const { claims } = await fullLogin()
    const rows = await eventually(async () => {
      const r = await db.selectFrom('audit_log').selectAll().orderBy('id').execute()
      // written in the background, so the order may differ
      expect(r.map((x) => x.event).sort()).toEqual(['login.succeeded', 'token.issued', 'user.created'])
      return r
    })
    for (const row of rows) {
      expect(row.app_id).toBe('slots')
      expect(row.ip).toBe(CLIENT_IP)
      expect(row.user_id ? uuidToString(row.user_id) : '').toBe(claims?.sub)
    }
  })

  it('records a failed login with its reason', async () => {
    google().profile = { ...google().profile, email_verified: false }
    await new Browser(hub).follow((await startLogin(config, c)).url)
    const row = await eventually(async () => db.selectFrom('audit_log').selectAll().where('event', '=', 'login.failed').executeTakeFirstOrThrow())
    expect(row).toMatchObject({ app_id: 'slots', details: '{"reason":"emailNotVerified"}' })
  })

  it('records a failed token request with the error code', async () => {
    const { url } = await new Browser(hub).follow((await startLogin(config, c)).url)
    const start = await startLogin(config, c)
    await expect(client.authorizationCodeGrant(config, new URL(url), {
      pkceCodeVerifier: start.verifier, expectedState: new URL(url).searchParams.get('state') ?? '',
    })).rejects.toMatchObject({ error: 'invalid_grant' })
    const row = await eventually(async () => db.selectFrom('audit_log').selectAll().where('event', '=', 'token.failed').executeTakeFirstOrThrow())
    expect(row).toMatchObject({ app_id: 'slots', details: '{"error":"invalid_grant"}' })
  })
})

describe('logs', () => {
  it('contain no codes, states or tokens when a Google login fails', async () => {
    google().tamperNext = { nonce: 'wrong' }
    const browser = new Browser(hub)
    const start = await startLogin(config, c)
    const { url } = await browser.follow(start.url)
    expect(logLines.length).toBeGreaterThan(0)
    const callback = new URL(url)
    const all = logLines.join('\n')
    for (const secret of [callback.searchParams.get('code'), callback.searchParams.get('state'), start.state, start.nonce]) {
      if (secret) expect(all).not.toContain(secret)
    }
  })
})

describe('sessions', () => {
  it('get a new id when the user logs in again (no session fixation)', async () => {
    const { browser } = await fullLogin()
    const before = browser.cookie('__Host-hub_session')?.value
    await fullLogin(browser, { prompt: 'login' })
    const after = browser.cookie('__Host-hub_session')?.value
    expect(before).toBeDefined()
    expect(after).toBeDefined()
    expect(after).not.toBe(before)
  })
})
