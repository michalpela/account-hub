import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { uuidToString, uuidv7, type Db } from '@account-hub/db'
import { createTestDb, dropAllTables } from '@account-hub/db/testing'
import { migrateToLatest } from '@account-hub/db'
import { exportJWK, generateKeyPair } from 'jose'
import * as client from 'openid-client'
import { createHubApp } from '../src/app.ts'
import type { HubConfig } from '../src/config.ts'
import type { LoginHandler } from '../src/interactions.ts'
import { createLogger, silentLogger, type Logger } from '@account-hub/web'
import { createGoogleLogin } from '../src/google.ts'
import type { Limits } from '../src/rate-limit.ts'
import { FakeGoogle, GOOGLE, GOOGLE_CLIENT, proxyFetch } from './fake-google.ts'
import { generateCookieKey, generateSigningKey, parseSigningKeys } from '../src/keys.ts'
import { testDbConfig } from '@account-hub/db/testing'

export const ISSUER = 'https://konto.test'
export const CLIENT_IP = '203.0.113.10'

export async function freshDb(): Promise<Db> {
  const db = createTestDb()
  await dropAllTables(db)
  await migrateToLatest(db)
  return db
}

export async function testConfig(): Promise<HubConfig> {
  return {
    issuer: ISSUER,
    port: 0,
    db: testDbConfig(),
    signingKeys: parseSigningKeys(JSON.stringify({ keys: [await generateSigningKey()] })),
    cookieKeys: [generateCookieKey()],
    google: GOOGLE_CLIENT,
    homeUrl: 'https://home.test',
  }
}

export type TestHub = {
  config: HubConfig
  /** fetch that sends https://konto.test requests to the local server, as the LiteSpeed proxy would */
  fetch: typeof fetch
  /** origins a test browser can open, with the fetch to use for each */
  routes: Record<string, typeof fetch>
  google: FakeGoogle | undefined
  close: () => Promise<void>
}

/**
 * Starts the hub on a random port. With `login` the Google step is replaced by that function;
 * without it the hub logs in through a fake Google.
 */
export async function startHub(db: Db, login?: LoginHandler, limits?: Limits, log?: Logger, floodLimit?: number): Promise<TestHub> {
  const config = await testConfig()
  const google = login ? undefined : new FakeGoogle()
  await google?.start()
  const app = createHubApp({
    config, db, log: log ?? (process.env['HUB_TEST_LOG'] ? createLogger() : silentLogger), ...(limits ? { limits } : {}), ...(floodLimit ? { floodLimit } : {}),
    ...(login ? { login } : {}),
    ...(google ? { google: createGoogleLogin({ ...GOOGLE_CLIENT, issuer: GOOGLE, fetch: google.fetch }) } : {}),
  })
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  const { port } = server.address() as AddressInfo
  const hubFetch = proxyFetch(ISSUER, port)
  return {
    config,
    fetch: hubFetch,
    routes: { [ISSUER]: hubFetch, ...(google ? { [GOOGLE]: google.fetch } : {}) },
    google,
    close: async () => {
      await google?.close()
      await new Promise<void>((resolve, reject) => { server.close((e) => { if (e) reject(e); else resolve() }) })
    },
  }
}

export async function insertUser(db: Db, over: { name?: string; email?: string; locale?: string } = {}): Promise<string> {
  const id = uuidv7()
  await db.insertInto('users').values({
    id, google_sub: `google-${uuidToString(id)}`, email: over.email ?? 'ala@example.com',
    name: over.name ?? 'Ala Kowalska', locale: over.locale ?? 'pl',
  }).execute()
  return uuidToString(id)
}

export type TestClient = {
  id: string
  redirectUri: string
  privateKey: CryptoKey
  kid: string
}

export async function insertClient(db: Db, id = 'slots', scopes = 'openid profile email'): Promise<TestClient> {
  const { publicKey, privateKey } = await generateKeyPair('ES256')
  const kid = `${id}-key-1`
  const redirectUri = `https://${id}.test/auth/callback`
  await db.insertInto('apps').values({
    id, name: id, url: `https://${id}.test`, scopes,
    redirect_uris: JSON.stringify([redirectUri]),
    jwks: JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] }),
  }).execute()
  return { id, redirectUri, privateKey, kid }
}

/** openid-client set up as a project would use it: private_key_jwt with the project's key. */
export async function rpConfig(hub: TestHub, c: TestClient): Promise<client.Configuration> {
  const config = await client.discovery(
    new URL(ISSUER), c.id, {}, client.PrivateKeyJwt({ key: c.privateKey, kid: c.kid }),
    { [client.customFetch]: hub.fetch },
  )
  config[client.customFetch] = hub.fetch
  return config
}

export type Cookie = { name: string; value: string; attributes: string }

/** A tiny browser: keeps cookies per host and follows redirects while they stay on known origins. */
export class Browser {
  readonly cookies = new Map<string, Cookie & { path: string; origin: string }>()
  private readonly routes: Record<string, typeof fetch>
  private readonly headers: Record<string, string>

  constructor(hub: TestHub, headers: Record<string, string> = {}) {
    this.routes = hub.routes
    this.headers = headers
  }

  /** A cookie by name, from any origin or from the given one. */
  cookie(name: string, origin?: string): (Cookie & { path: string }) | undefined {
    return [...this.cookies.values()].find((c) => c.name === name && (!origin || c.origin === origin))
  }

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const target = new URL(url)
    const route = this.routes[target.origin]
    if (!route) throw new Error(`Browser cannot open ${target.origin}`)
    const cookie = [...this.cookies.values()]
      .filter((c) => c.origin === target.origin && target.pathname.startsWith(c.path))
      .map((c) => `${c.name}=${c.value}`).join('; ')
    const headers = new Headers(init.headers)
    for (const [k, v] of Object.entries(this.headers)) headers.set(k, v)
    if (cookie) headers.set('cookie', cookie)
    const response = await route(url, { ...init, headers })
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attrs] = line.split(';')
      const eq = pair.indexOf('=')
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      const attributes = attrs.map((a) => a.trim()).join('; ')
      const path = /(?:^|; )path=([^;]*)/i.exec(attributes)?.[1] ?? '/'
      const key = `${target.origin} ${name}`
      if (!value || /expires=Thu, 01 Jan 1970/i.test(attributes)) this.cookies.delete(key)
      else this.cookies.set(key, { name, value, attributes, path, origin: target.origin })
    }
    return response
  }

  /**
   * Follows redirects. Returns the first URL on an origin the browser does not know (for example the project),
   * or the first URL that starts with `stopAt`, without opening it.
   */
  async follow(url: string, init: RequestInit = {}, stopAt?: string): Promise<{ url: string; response: Response }> {
    let next = url
    let options = init
    for (let i = 0; i < 20; i++) {
      const response = await this.request(next, options)
      options = {}
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || !location) return { url: next, response }
      next = new URL(location, next).href
      if (!this.routes[new URL(next).origin] || (stopAt && next.startsWith(stopAt))) return { url: next, response }
    }
    throw new Error('Too many redirects')
  }

  /** Sends a form like a browser does (with Origin) and follows the redirects. */
  submit(url: string, fields: Record<string, string> = {}, origin = new URL(url).origin): Promise<{ url: string; response: Response }> {
    return this.follow(url, {
      method: 'POST', body: new URLSearchParams(fields).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    })
  }

  /** Reads the action and hidden fields of the form in a page that posts to a URL matching `action`. */
  static form(page: string, action: RegExp): { action: string; fields: Record<string, string> } {
    for (const match of page.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)) {
      const [, formAction = '', inner = ''] = match
      if (!action.test(formAction)) continue
      const fields: Record<string, string> = {}
      for (const [tag] of inner.matchAll(/<input[^>]*>/g)) {
        const name = /name="([^"]+)"/.exec(tag)?.[1]
        const value = /value="([^"]*)"/.exec(tag)?.[1] ?? ''
        // like a browser: checkboxes and radio buttons are sent only when checked
        if (!name || (/type="(checkbox|radio)"/.test(tag) && !/\schecked/.test(tag))) continue
        fields[name] = value
      }
      for (const [, name = '', value = ''] of inner.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([^<]*)<\/textarea>/g)) fields[name] = value
      return { action: formAction, fields }
    }
    throw new Error(`No form posting to ${String(action)}`)
  }
}

/** The start of a PNG file with this size: enough for the checks of the hub. */
export function pngOf(width: number, height = width): Buffer {
  const png = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(png)
  png.write('IHDR', 12, 'latin1')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

/** Login handler for tests: logs in as the given user without Google. */
export const loginAs = (accountId: () => string): LoginHandler => async (req, res, provider) => {
  await provider.interactionFinished(req, res, { login: { accountId: accountId() } }, { mergeWithLastSubmission: false })
}

export async function startLogin(config: client.Configuration, c: TestClient, scope = 'openid profile email', extra: Record<string, string> = {}) {
  const verifier = client.randomPKCECodeVerifier()
  const state = client.randomState()
  const nonce = client.randomNonce()
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: c.redirectUri, scope, state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256', ...extra,
  })
  return { url: url.href, verifier, state, nonce }
}

/** Waits until `check` passes, for writes that happen in the background (audit log). */
export async function eventually<T>(check: () => Promise<T>, timeoutMs = 2000): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() > end) throw error
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
}
