import { dbConfigFromEnv, type DbConfig } from '@account-hub/db'

export type HomeConfig = {
  homeUrl: string
  issuer: string
  port: number
  db: DbConfig
  clientId: string
  clientKey: string
  cookieSecret: string
  /** Shown in the privacy policy. */
  privacy: { controller: string; email: string }
}

type Env = Record<string, string | undefined>

function required(env: Env, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`Missing setting ${name}`)
  return value
}

function origin(env: Env, name: string): string {
  const text = required(env, name)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`${name} is not a valid URL`)
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  if (url.protocol !== 'https:' && !local) throw new Error(`${name} must use https`)
  if (url.origin !== text) throw new Error(`${name} must be an origin like https://pepelke.com`)
  return url.origin
}

function email(env: Env, name: string): string {
  const text = required(env, name)
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(text)) throw new Error(`${name} is not an email address`)
  return text
}

export function homeConfigFromEnv(env: Env = process.env): HomeConfig {
  const port = Number(env['HOME_PORT'] ?? env['PORT'] ?? 3001)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid PORT')
  const cookieSecret = required(env, 'HOME_COOKIE_SECRET')
  if (cookieSecret.length < 32) throw new Error('HOME_COOKIE_SECRET must have at least 32 characters')
  return {
    homeUrl: origin(env, 'HOME_URL'),
    issuer: origin(env, 'ISSUER'),
    port,
    db: dbConfigFromEnv(env),
    clientId: env['HOME_CLIENT_ID'] ?? 'home',
    clientKey: required(env, 'HOME_CLIENT_KEY'),
    cookieSecret,
    privacy: { controller: required(env, 'PRIVACY_CONTROLLER'), email: email(env, 'PRIVACY_EMAIL') },
  }
}
