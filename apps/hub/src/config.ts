import { dbConfigFromEnv, type DbConfig } from '@account-hub/db'
import { parseCookieKeys, parseSigningKeys, type SigningKeys } from './keys.ts'

export type HubConfig = {
  issuer: string
  port: number
  db: DbConfig
  signingKeys: SigningKeys
  cookieKeys: string[]
  google: { clientId: string; clientSecret: string }
}

type Env = Record<string, string | undefined>

function required(env: Env, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`Missing setting ${name}`)
  return value
}

/** Issuer must be an origin without a path or trailing slash, https outside of local development. */
export function parseIssuer(text: string): string {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('ISSUER is not a valid URL')
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  if (url.protocol !== 'https:' && !local) throw new Error('ISSUER must use https')
  if (url.origin !== text) throw new Error('ISSUER must be an origin like https://konto.pepelke.com')
  return url.origin
}

export function hubConfigFromEnv(env: Env = process.env): HubConfig {
  const port = Number(env['PORT'] ?? 3000)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid PORT')
  return {
    issuer: parseIssuer(required(env, 'ISSUER')),
    port,
    db: dbConfigFromEnv(env),
    signingKeys: parseSigningKeys(required(env, 'HUB_SIGNING_KEYS')),
    cookieKeys: parseCookieKeys(required(env, 'COOKIE_KEYS')),
    google: { clientId: required(env, 'GOOGLE_CLIENT_ID'), clientSecret: required(env, 'GOOGLE_CLIENT_SECRET') },
  }
}
