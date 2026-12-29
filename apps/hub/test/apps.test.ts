import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidFromString, type Db } from '@account-hub/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, listApps, parseAppSpec, saveApp } from '../src/apps.ts'
import { clientMetadata, createAdapterFactory } from '../src/oidc/adapter.ts'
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

const noLoginSpec = (over: Record<string, unknown> = {}) => JSON.stringify({
  id: 'pdf', name: 'PDF tools', url: 'https://pdf.test/', login: false,
  privacy: { pl: 'Pliki zostają w przeglądarce.', en: 'The files stay in the browser.' }, ...over,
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
      scopes: ['openid', 'profile', 'email'], post_logout_redirect_uris: [], listed: true, disabled: false, login: true,
    })
  })

  it('accepts an app without login, which has no login settings', () => {
    expect(parseAppSpec(noLoginSpec())).toMatchObject({ id: 'pdf', login: false, listed: true, disabled: false })
    expect(problems(noLoginSpec({ privacy: undefined }))).toContain('privacy: is required for a listed app')
    expect(problems(noLoginSpec({ privacy: undefined, listed: false }))).toBe('no error')
  })

  for (const [field, value] of [
    ['redirect_uris', ['https://pdf.test/auth/callback']],
    ['redirect_uris', []],
    ['post_logout_redirect_uris', []],
    ['jwks', { keys: [] }],
    ['scopes', ['openid']],
    ['delete_url', 'https://pdf.test/delete'],
    ['delete_url', null],
    ['access', 'selected'],
  ] as const) {
    it(`refuses ${field} ${JSON.stringify(value)} in an app without login`, () => {
      expect(problems(noLoginSpec({ [field]: value }))).toContain(`- ${field}: is not allowed with "login": false`)
    })
  }

  it('still needs the addresses and keys of an app with login, and login must be true or false', () => {
    const message = problems(noLoginSpec({ login: true }))
    expect(message).toContain('- redirect_uris')
    expect(message).toContain('- jwks')
    for (const login of ['false', 0, null]) expect(problems(spec({ login }))).toContain('login: must be true or false')
  })

  it('needs a privacy text in both languages for a listed app', () => {
    expect(problems(spec({ privacy: undefined }))).toContain('privacy: is required for a listed app')
    expect(problems(spec({ privacy: { pl: 'Rozliczka przechowuje grupy i wydatki.' } }))).toContain('privacy.en')
    expect(problems(spec({ privacy: { pl: 'za krótko', en: 'too short' } }))).toContain('too short')
    expect(problems(spec({ privacy: undefined, listed: false }))).toBe('no error')
  })

  it('takes the name and description as one text or in both languages', () => {
    const both = { pl: 'Narzędzia', en: 'Tools' }
    expect(parseAppSpec(spec({ name: both, description: both }))).toMatchObject({ name: both, description: both })
    expect(parseAppSpec(noLoginSpec({ name: both, description: 'One text' }))).toMatchObject({ name: both, description: 'One text' })
    for (const bad of [{ pl: 'Tylko polski' }, { pl: 'x', en: '' }, { ...both, de: 'x' }, '', 5, 'x'.repeat(301), { pl: 'x', en: 'x'.repeat(301) }]) {
      expect(problems(spec({ name: bad })), JSON.stringify(bad)).toContain('- name')
      expect(problems(spec({ description: bad })), JSON.stringify(bad)).toContain('- description')
    }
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

  it('saves the translations, and removes them when the file has plain texts again', async () => {
    const saved = async () => {
      const row = await db.selectFrom('apps').select(['name', 'description', 'translations']).executeTakeFirstOrThrow()
      return { ...row, translations: row.translations ? JSON.parse(row.translations) as unknown : null }
    }
    const name = { pl: 'Rozliczka', en: 'Settle up' }
    await saveApp(db, parseAppSpec(spec({ name, description: 'x'.repeat(300) })))
    expect(await saved()).toEqual({ name: 'Rozliczka', description: 'x'.repeat(300), translations: { name } })
    const description = { pl: 'Wspólne wydatki', en: 'Shared expenses' }
    await saveApp(db, parseAppSpec(spec({ description })), { update: true, texts: true })
    expect(await saved()).toEqual({ name: 'Rozliczka', description: 'Wspólne wydatki', translations: { description } })
    await saveApp(db, parseAppSpec(spec()), { update: true, texts: true })
    expect(await saved()).toEqual({ name: 'Rozliczka', description: null, translations: null })
  })

  it('keeps the name, description and "listed" in an update without "texts", because the panel can change them', async () => {
    const texts = { name: 'From the panel', description: 'Also from the panel', translations: null, listed: 1 }
    await saveApp(db, parseAppSpec(spec()))
    await db.updateTable('apps').set({ ...texts, listed: true }).execute()
    const url = 'https://rozliczka.pepelke.com/new'
    await saveApp(db, parseAppSpec(spec({ description: 'From the file', listed: false, url })), { update: true })
    expect(await db.selectFrom('apps').selectAll().executeTakeFirstOrThrow()).toMatchObject({ ...texts, url })
    // a file for an unlisted app needs no privacy text, but the app is listed now
    await expect(saveApp(db, parseAppSpec(spec({ listed: false, privacy: undefined })), { update: true })).rejects.toThrow('"privacy" is required')
    await saveApp(db, parseAppSpec(spec({ listed: false, privacy: undefined })), { update: true, texts: true })
    expect(await db.selectFrom('apps').selectAll().executeTakeFirstOrThrow()).toMatchObject({ name: 'Rozliczka', listed: 0, privacy: null })
  })

  it('sets the access from the file, but an update without it keeps the choice from the panel', async () => {
    expect(problems(spec({ access: 'nobody' }))).toContain('- access')
    await saveApp(db, parseAppSpec(spec({ access: 'admins' })))
    await saveApp(db, parseAppSpec(spec()), { update: true })
    expect((await listApps(db))[0]?.access).toBe('admins')
    await expect(saveApp(db, withoutLogin(), { update: true })).rejects.toThrow('limited access')
    await saveApp(db, parseAppSpec(spec({ access: 'everyone' })), { update: true })
    expect((await listApps(db))[0]?.access).toBe('everyone')
  })

  it('counts the users of each app', async () => {
    await saveApp(db, parseAppSpec(spec()))
    const user = await insertUser(db)
    await db.insertInto('user_apps').values({ user_id: uuidFromString(user), app_id: 'rozliczka' }).execute()
    expect((await listApps(db))[0]?.users).toBe(1)
  })

  it('saves an app without login, which the provider does not know as a client', async () => {
    await saveApp(db, parseAppSpec(noLoginSpec()))
    await saveApp(db, parseAppSpec(spec()))
    expect(await listApps(db)).toMatchObject([{ id: 'pdf', login: false, keys: [], users: 0 }, { id: 'rozliczka', login: true }])
    const clients = createAdapterFactory(db)('Client')
    expect(await clients.find('rozliczka')).toMatchObject({ client_id: 'rozliczka' })
    expect(await clients.find('pdf')).toBeUndefined()
    // also when the row still has keys and addresses
    await db.updateTable('apps').set({ login: false }).where('id', '=', 'rozliczka').execute()
    expect(await clients.find('rozliczka')).toBeUndefined()
  })

  const withoutLogin = () => parseAppSpec(noLoginSpec({ id: 'rozliczka' }))

  it('can turn the login of an app without users off (which clears its login settings) and on again', async () => {
    await saveApp(db, parseAppSpec(spec({ delete_url: 'https://rozliczka.pepelke.com/delete' })))
    expect(await saveApp(db, withoutLogin(), { update: true })).toBe('updated')
    expect(await db.selectFrom('apps').selectAll().executeTakeFirstOrThrow()).toMatchObject({
      login: 0, redirect_uris: '[]', jwks: '{"keys":[]}', scopes: '', delete_url: null,
    })
    await saveApp(db, parseAppSpec(spec()), { update: true })
    expect((await listApps(db))[0]).toMatchObject({ login: true, keys: [publicJwk['kid']] })
  })

  for (const table of ['user_apps', 'app_logins'] as const) {
    it(`does not turn the login off when the app has users in ${table}`, async () => {
      await saveApp(db, parseAppSpec(spec()))
      const user = uuidFromString(await insertUser(db))
      await db.insertInto(table).values({ user_id: user, app_id: 'rozliczka' }).execute()
      await expect(saveApp(db, withoutLogin(), { update: true })).rejects.toThrow('already has users')
      expect((await listApps(db))[0]).toMatchObject({ name: 'Rozliczka', login: true, keys: [publicJwk['kid']] })
      // other changes still work
      expect(await saveApp(db, parseAppSpec(spec({ name: 'New name' })), { update: true })).toBe('updated')
    })
  }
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
    writeFileSync(file, spec({ name: 'New name' }))
    const name = async () => (await db.selectFrom('apps').select('name').executeTakeFirstOrThrow()).name
    expect(run('add', file, '--update')).toContain('Use --texts')
    expect(await name()).toBe('Rozliczka')
    expect(run('add', file, '--update', '--texts')).not.toContain('Use --texts')
    expect(await name()).toBe('New name')
    expect(() => run('add', file, '--texts')).toThrow(/Usage/)
    expect(run('list')).toMatch(/^rozliczka\tactive\t0 users\thttps:\/\/rozliczka\.pepelke\.com\//m)
  })

  it('adds and lists an app without login', () => {
    const file = join(dir, 'pdf.json')
    writeFileSync(file, noLoginSpec())
    expect(run('add', file)).toContain('App "pdf" added.')
    expect(run('list')).toBe('pdf\tactive\tno login\thttps://pdf.test/\n')
  })

  it('saves the app also when its icon cannot be downloaded, and says so', async () => {
    const file = join(dir, 'icon.json')
    writeFileSync(file, noLoginSpec({ url: 'http://localhost:9/', icon: 'http://localhost:9/icon.png' })) // nothing listens there
    expect(() => run('add', file)).toThrow(/icon was NOT saved/)
    expect(await db.selectFrom('apps').select('id').execute()).toEqual([{ id: 'pdf' }])
  })

  it('gives and takes the administrator role of a user who has logged in', async () => {
    await insertUser(db, { email: 'ala@example.com' })
    expect(() => run('admin', 'add', 'nobody@example.com')).toThrow(/must log in first/)
    expect(() => run('admin', 'add', 'àla@example.com')).toThrow(/must log in first/)
    expect(() => run('admin', 'add')).toThrow(/Usage/)
    expect(run('admin', 'add', 'Ala@Example.com')).toContain('added')
    expect(run('admin', 'list')).toBe('ala@example.com\tAla Kowalska\n')
    expect(run('admin', 'remove', 'ala@example.com')).toContain('removed')
    expect(run('admin', 'list')).toBe('')
    const events = await db.selectFrom('audit_log').select('event').where('event', 'like', 'admin.%').orderBy('id').execute()
    expect(events.map((e) => e.event)).toEqual(['admin.added', 'admin.removed'])
  })

  it('reports problems in the file and saves nothing', async () => {
    const file = join(dir, 'bad.json')
    writeFileSync(file, spec({ redirect_uris: ['http://evil.test/cb'] }))
    expect(() => run('add', file)).toThrow(/redirect_uris\.0: must use https/)
    expect(await db.selectFrom('apps').select('id').execute()).toEqual([])
  })
})
