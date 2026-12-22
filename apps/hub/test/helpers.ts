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
  }
}

export type TestHub = {
  config: HubConfig
  /** fetch that sends https://konto.test requests to the local server, as the LiteSpeed proxy would */
  fetch: typeof fetch
  close: () => Promise<void>
}

export async function startHub(db: Db, login?: LoginHandler): Promise<TestHub> {
  const config = await testConfig()
  const app = createHubApp({ config, db, ...(login ? { login } : {}), log: () => undefined })
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  const { port } = server.address() as AddressInfo
  const hubFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    if (url.origin !== ISSUER) throw new Error(`Unexpected request to ${url.origin}`)
    const local = new URL(url.pathname + url.search, `http://127.0.0.1:${port}`)
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers)
    headers.set('x-forwarded-proto', 'https')
    headers.set('x-forwarded-host', 'konto.test')
    headers.set('x-forwarded-for', CLIENT_IP)
    return fetch(local, {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      headers,
      body: init?.body ?? null,
      redirect: 'manual',
    })
  }
  return {
    config,
    fetch: hubFetch,
    close: () => new Promise((resolve, reject) => { server.close((e) => { if (e) reject(e); else resolve() }) }),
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

/** A tiny browser: keeps cookies for konto.test and follows redirects until it leaves the hub. */
export class Browser {
  readonly cookies = new Map<string, Cookie & { path: string }>()
  private readonly hubFetch: typeof fetch

  constructor(hub: TestHub) {
    this.hubFetch = hub.fetch
  }

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const target = new URL(url)
    const cookie = [...this.cookies.values()]
      .filter((c) => target.pathname.startsWith(c.path))
      .map((c) => `${c.name}=${c.value}`).join('; ')
    const headers = new Headers(init.headers)
    if (cookie) headers.set('cookie', cookie)
    const response = await this.hubFetch(url, { ...init, headers })
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attrs] = line.split(';')
      const eq = pair.indexOf('=')
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      const attributes = attrs.map((a) => a.trim()).join('; ')
      const path = /(?:^|; )path=([^;]*)/i.exec(attributes)?.[1] ?? '/'
      if (!value || /expires=Thu, 01 Jan 1970/i.test(attributes)) this.cookies.delete(name)
      else this.cookies.set(name, { name, value, attributes, path })
    }
    return response
  }

  /** Follows redirects inside the hub. Returns the first URL outside of it (for example the project callback). */
  async follow(url: string): Promise<{ url: string; response: Response }> {
    let next = url
    for (let i = 0; i < 20; i++) {
      const response = await this.request(next)
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || !location) return { url: next, response }
      next = new URL(location, next).href
      if (!next.startsWith(ISSUER)) return { url: next, response }
    }
    throw new Error('Too many redirects')
  }
}

/** Login handler for tests: logs in as the given user without Google. */
export const loginAs = (accountId: () => string): LoginHandler => async (req, res, provider) => {
  await provider.interactionFinished(req, res, { login: { accountId: accountId() } }, { mergeWithLastSubmission: false })
}

export async function startLogin(config: client.Configuration, c: TestClient, scope = 'openid profile email') {
  const verifier = client.randomPKCECodeVerifier()
  const state = client.randomState()
  const nonce = client.randomNonce()
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: c.redirectUri, scope, state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  })
  return { url: url.href, verifier, state, nonce }
}
