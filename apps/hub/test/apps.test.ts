import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Db } from '@account-hub/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, listApps, parseAppSpec, saveApp } from '../src/apps.ts'
import { clientMetadata } from '../src/oidc/adapter.ts'
import { freshDb, insertUser } from './helpers.ts'

let db: Db
let publicJwk: Record<string, unknown>

beforeAll(async () => {
  db = await freshDb()
  publicJwk = { ...(await generateAppKey('rozliczka')).publicJwk }
})
afterAll(async () => { await db.destroy() })
beforeEach(async () => {
  await db.deleteFrom('user_apps').execute()
  await db.deleteFrom('users').execute()
  await db.deleteFrom('apps').execute()
})

const spec = (over: Record<string, unknown> = {}) => JSON.stringify({
  id: 'rozliczka', name: 'Rozliczka', url: 'https://rozliczka.pepelke.com/',
  redirect_uris: ['https://rozliczka.pepelke.com/auth/callback'],
  jwks: { keys: [publicJwk] },
  privacy: { pl: 'Rozliczka przechowuje grupy i wydatki.', en: 'Rozliczka stores groups and expenses.' }, ...over,
})

const problems = (text: string) => {
  try {
    parseAppSpec(text)
  } catch (error) {
    return (error as Error).message
  }
  return 'no error'
}

describe('app file', () => {
  it('accepts a valid file and fills in the defaults', () => {
    expect(parseAppSpec(spec())).toMatchObject({
      scopes: ['openid', 'profile', 'email'], post_logout_redirect_uris: [], listed: true, disabled: false,
    })
  })

  it('needs a privacy text in both languages for a listed app', () => {
    expect(problems(spec({ privacy: undefined }))).toContain('privacy: is required for a listed app')
    expect(problems(spec({ privacy: { pl: 'Rozliczka przechowuje grupy i wydatki.' } }))).toContain('privacy.en')
    expect(problems(spec({ privacy: { pl: 'za krótko', en: 'too short' } }))).toContain('too short')
    expect(problems(spec({ privacy: undefined, listed: false }))).toBe('no error')
  })

  it('refuses a private key', async () => {
    const { privateJwk } = await generateAppKey('rozliczka')
    expect(problems(spec({ jwks: { keys: [privateJwk] } }))).toContain('PRIVATE key')
  })

  for (const [what, key] of [
    ['an RSA key', { kty: 'RSA', n: 'x', e: 'AQAB', kid: 'rsa-1' }],
    ['a P-384 key', { kty: 'EC', crv: 'P-384', x: 'a'.repeat(64), y: 'a'.repeat(64), kid: 'p384-1' }],
    ['a symmetric key', { kty: 'oct', k: 'secret', kid: 'oct-1' }],
    ['a key without kid', { kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'a'.repeat(43) }],
    ['a key for encryption', { kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'a'.repeat(43), kid: 'enc-1', use: 'enc' }],
  ] as const) {
    it(`refuses ${what}`, () => {
      expect(problems(spec({ jwks: { keys: [key] } }))).toContain('public EC P-256')
    })
  }

  it('refuses two keys with the same kid', () => {
    expect(problems(spec({ jwks: { keys: [publicJwk, publicJwk] } }))).toContain('duplicate kid')
  })

  for (const uri of [
    'http://rozliczka.pepelke.com/auth/callback',
    'https://rozliczka.pepelke.com/auth/callback#x',
    'https://*.pepelke.com/auth/callback',
    'https://user:pass@rozliczka.pepelke.com/cb',
    'https://ROZLICZKA.pepelke.com/cb',
    'javascript:alert(1)',
    'auth/callback',
  ]) {
    it(`refuses the redirect URI ${uri}`, () => {
      expect(problems(spec({ redirect_uris: [uri] }))).toContain('redirect_uris.0')
    })
  }

  it('allows http only for localhost', () => {
    expect(problems(spec({ redirect_uris: ['http://localhost:5173/auth/callback'] }))).toBe('no error')
  })

  it('refuses unknown scopes, missing openid and unknown fields', () => {
    expect(problems(spec({ scopes: ['openid', 'offline_access'] }))).toContain('scopes')
    expect(problems(spec({ scopes: ['profile'] }))).toContain('must include openid')
    expect(problems(spec({ client_secret: 'x' }))).toContain('client_secret')
  })

  it('refuses a bad id', () => {
    expect(problems(spec({ id: 'Rozliczka' }))).toContain('id')
    expect(problems(spec({ id: '1app' }))).toContain('id')
  })

  it('refuses something that is not JSON', () => {
    expect(problems('{')).toBe('The app file is not valid JSON')
  })
})

describe('saving apps', () => {
  it('adds an app that the provider can use as a client', async () => {
    expect(await saveApp(db, parseAppSpec(spec({ post_logout_redirect_uris: ['https://rozliczka.pepelke.com/'] })))).toBe('added')
    const app = await db.selectFrom('apps').selectAll().where('id', '=', 'rozliczka').executeTakeFirstOrThrow()
    expect(clientMetadata(app)).toMatchObject({
      client_id: 'rozliczka',
      redirect_uris: ['https://rozliczka.pepelke.com/auth/callback'],
      post_logout_redirect_uris: ['https://rozliczka.pepelke.com/'],
      scope: 'openid profile email',
      token_endpoint_auth_method: 'private_key_jwt',
      jwks: { keys: [{ ...publicJwk, alg: 'ES256', use: 'sig' }] },
    })
  })

  it('does not overwrite an app without --update, and does not update a missing one', async () => {
    await saveApp(db, parseAppSpec(spec()))
    await expect(saveApp(db, parseAppSpec(spec()))).rejects.toThrow('already exists')
    await expect(saveApp(db, parseAppSpec(spec({ id: 'other' })), { update: true })).rejects.toThrow('does not exist')
  })

  it('adds a second key for key rotation and can disable the app', async () => {
    await saveApp(db, parseAppSpec(spec()))
    const next = (await generateAppKey('rozliczka')).publicJwk
    expect(await saveApp(db, parseAppSpec(spec({ jwks: { keys: [publicJwk, next] }, disabled: true })), { update: true })).toBe('updated')
    const [summary] = await listApps(db)
    expect(summary).toMatchObject({ id: 'rozliczka', disabled: true, keys: [publicJwk['kid'], next.kid], users: 0 })
  })

  it('counts the users of each app', async () => {
    await saveApp(db, parseAppSpec(spec()))
    const { uuidFromString } = await import('@account-hub/db')
    const user = await insertUser(db)
    await db.insertInto('user_apps').values({ user_id: uuidFromString(user), app_id: 'rozliczka' }).execute()
    expect((await listApps(db))[0]?.users).toBe(1)
  })
})

describe('app command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-app-'))
  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
  const run = (...args: string[]) => execFileSync(process.execPath, ['apps/hub/src/cli/app.ts', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DB_NAME: 'account_hub_test', DB_HOST: '127.0.0.1', DB_PORT: '3307', DB_USER: 'hub', DB_PASSWORD: 'hub-local-only' },
  })

  it('prints a key pair whose public part is accepted in an app file', () => {
    const out = run('keygen', 'rozliczka')
    const privateLine = /^HUB_CLIENT_KEY='(.+)'$/m.exec(out)?.[1] ?? ''
    expect(JSON.parse(privateLine)).toHaveProperty('d')
    const publicLine = out.trim().split('\n').at(-1) ?? ''
    const pub = JSON.parse(publicLine) as Record<string, unknown>
    expect(pub).not.toHaveProperty('d')
    expect(problems(spec({ jwks: { keys: [pub] } }))).toBe('no error')
  })

  it('names the private key HOME_CLIENT_KEY for the home page', () => {
    const out = run('keygen', 'home')
    expect(out).toMatch(/^HOME_CLIENT_KEY='\{.+\}'$/m)
    expect(out).not.toContain('HUB_CLIENT_KEY')
  })

  it('adds and lists an app from a file', async () => {
    const file = join(dir, 'app.json')
    writeFileSync(file, spec())
    expect(run('add', file)).toContain('App "rozliczka" added.')
    // settings from the environment win over .env, so this went to the test database
    expect(await db.selectFrom('apps').select('id').execute()).toEqual([{ id: 'rozliczka' }])
    expect(run('list')).toMatch(/^rozliczka\tactive\t0 users\thttps:\/\/rozliczka\.pepelke\.com\//m)
  })

  it('reports problems in the file and saves nothing', async () => {
    const file = join(dir, 'bad.json')
    writeFileSync(file, spec({ redirect_uris: ['http://evil.test/cb'] }))
    expect(() => run('add', file)).toThrow(/redirect_uris\.0: must use https/)
    expect(await db.selectFrom('apps').select('id').execute()).toEqual([])
  })
})
