import { createHash, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import express from 'express'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export const GOOGLE = 'https://accounts.google.test'
export const GOOGLE_CLIENT = { clientId: 'hub-client.apps.googleusercontent.test', clientSecret: 'google-secret-for-tests' }

export type FakeProfile = {
  sub: string
  email?: string
  email_verified?: boolean
  name?: string
  given_name?: string
  picture?: string
  locale?: string
}

type Pending = { clientId: string; redirectUri: string; nonce: string; challenge: string }

/** A small Google stand-in: discovery, JWKS, an authorization endpoint that answers at once, and a token endpoint. */
export class FakeGoogle {
  profile: FakeProfile = { sub: '1001', email: 'ala@gmail.test', email_verified: true, name: 'Ala Kowalska', given_name: 'Ala' }
  /** Set to make the next authorization answer with this error, like a user pressing "Cancel". */
  denyNext = false
  /** Changes the ID token of the next exchange, to test that the hub rejects it. */
  tamperNext: Partial<{ nonce: string; aud: string; iss: string }> | undefined
  authorizationRequests: URLSearchParams[] = []
  fetch: typeof fetch = () => Promise.reject(new Error('not started'))

  private readonly codes = new Map<string, Pending>()
  private server: Server | undefined

  async start(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('RS256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'google-1', alg: 'RS256', use: 'sig' }
    const app = express()
    app.use(express.urlencoded({ extended: false }))

    app.get('/.well-known/openid-configuration', (_req, res) => {
      res.json({
        issuer: GOOGLE,
        authorization_endpoint: `${GOOGLE}/o/oauth2/v2/auth`,
        token_endpoint: `${GOOGLE}/token`,
        jwks_uri: `${GOOGLE}/oauth2/v3/certs`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      })
    })
    app.get('/oauth2/v3/certs', (_req, res) => { res.json({ keys: [jwk] }) })

    app.get('/o/oauth2/v2/auth', (req, res) => {
      const q = new URLSearchParams(req.url.split('?')[1] ?? '')
      this.authorizationRequests.push(q)
      const back = new URL(q.get('redirect_uri') ?? '')
      back.searchParams.set('state', q.get('state') ?? '')
      if (this.denyNext) {
        this.denyNext = false
        back.searchParams.set('error', 'access_denied')
      } else {
        const code = randomBytes(16).toString('hex')
        this.codes.set(code, {
          clientId: q.get('client_id') ?? '', redirectUri: q.get('redirect_uri') ?? '',
          nonce: q.get('nonce') ?? '', challenge: q.get('code_challenge') ?? '',
        })
        back.searchParams.set('code', code)
      }
      res.redirect(302, back.href)
    })

    app.post('/token', async (req, res) => {
      const body = req.body as Record<string, string>
      const pending = this.codes.get(body['code'] ?? '')
      this.codes.delete(body['code'] ?? '')
      const challenge = createHash('sha256').update(body['code_verifier'] ?? '').digest('base64url')
      if (!pending || body['client_id'] !== GOOGLE_CLIENT.clientId || body['client_secret'] !== GOOGLE_CLIENT.clientSecret
        || body['redirect_uri'] !== pending.redirectUri || challenge !== pending.challenge) {
        res.status(400).json({ error: 'invalid_grant' })
        return
      }
      const tamper = this.tamperNext ?? {}
      this.tamperNext = undefined
      const idToken = await new SignJWT({ ...this.profile, nonce: tamper.nonce ?? pending.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'google-1' })
        .setIssuer(tamper.iss ?? GOOGLE).setAudience(tamper.aud ?? pending.clientId)
        .setIssuedAt().setExpirationTime('5m').sign(privateKey)
      res.json({ access_token: 'google-access', token_type: 'Bearer', expires_in: 3600, id_token: idToken })
    })

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
    })
    this.server = server
    const { port } = server.address() as AddressInfo
    this.fetch = proxyFetch(GOOGLE, port)
  }

  close(): Promise<void> {
    const server = this.server
    return new Promise((resolve) => {
      if (server) server.close(() => { resolve() })
      else resolve()
    })
  }
}

/** fetch that sends requests for `origin` to a local port, like a proxy that terminates TLS. */
export function proxyFetch(origin: string, port: number): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    if (url.origin !== origin) return Promise.reject(new Error(`Unexpected request to ${url.origin}`))
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers)
    headers.set('x-forwarded-proto', 'https')
    headers.set('x-forwarded-host', url.host)
    // like LiteSpeed: append the address of the connecting client to whatever the client sent
    const forwarded = headers.get('x-forwarded-for')
    headers.set('x-forwarded-for', forwarded ? `${forwarded}, 203.0.113.10` : '203.0.113.10')
    return fetch(new URL(url.pathname + url.search, `http://127.0.0.1:${port}`), {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      headers,
      body: init?.body ?? null,
      redirect: 'manual',
    })
  }
}
