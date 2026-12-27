import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appsOfUser, uuidFromString, type Db } from '@account-hub/db'
import { testDbConfig } from '@account-hub/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../src/apps.ts'
import { importUsers, parseImport, type ImportResult } from '../src/import-users.ts'
import { Browser, freshDb, startHub, type TestHub } from './helpers.ts'

let db: Db
let hub: TestHub
let publicJwk: object

beforeAll(async () => {
  db = await freshDb()
  hub = await startHub(db)
  publicJwk = (await generateAppKey('rozliczka')).publicJwk
})
afterAll(async () => {
  await hub.close()
  await db.destroy()
})
beforeEach(async () => {
  for (const table of ['oidc_store', 'google_logins', 'audit_log', 'user_apps', 'users', 'apps'] as const) await db.deleteFrom(table).execute()
  await saveApp(db, parseAppSpec(JSON.stringify({
    id: 'rozliczka', name: 'Rozliczka', url: 'https://rozliczka.test/', redirect_uris: ['https://rozliczka.test/auth/callback'],
    jwks: { keys: [publicJwk] }, listed: false,
  })))
})

const ala = { local_id: 7, google_sub: '1001', email: 'Ala@Gmail.test', name: 'Ala' }
const jan = { local_id: 'b-2', google_sub: '1002', email: 'jan@gmail.test', name: 'Jan', locale: 'en' }
const file = (...users: object[]) => JSON.stringify(users)
const users = () => db.selectFrom('users').select(['google_sub', 'email', 'name', 'locale']).orderBy('google_sub').execute()

describe('user import', () => {
  it('creates accounts that the first Google login then finds', async () => {
    const [first, second] = await importUsers(db, 'rozliczka', parseImport(file(ala, jan)))
    expect([first?.local_id, first?.created, second?.local_id, second?.created]).toEqual([7, true, 'b-2', true])
    expect(await users()).toEqual([
      { google_sub: '1001', email: 'ala@gmail.test', name: 'Ala', locale: 'pl' }, { google_sub: '1002', email: 'jan@gmail.test', name: 'Jan', locale: 'en' },
    ])
    // the deletion of the account will ask the app to delete its data
    expect((await appsOfUser(db, uuidFromString(first?.sub ?? ''))).map((a) => a.id)).toEqual(['rozliczka'])

    if (hub.google) hub.google.profile = { sub: '1001', email: 'new-address@gmail.test', email_verified: true, name: 'Ala' }
    const params = new URLSearchParams({
      client_id: 'rozliczka', response_type: 'code', redirect_uri: 'https://rozliczka.test/auth/callback', scope: 'openid',
      state: 'state-state-state', nonce: 'nonce', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256',
    })
    const { url } = await new Browser(hub).follow(`https://konto.test/auth?${params.toString()}`)
    expect(url).toContain('code=')
    expect((await users()).map((u) => u.email)).toEqual(['new-address@gmail.test', 'jan@gmail.test']) // the same account
  })

  it('gives the same ids again and leaves existing accounts unchanged', async () => {
    const [first] = await importUsers(db, 'rozliczka', parseImport(file(ala)))
    const [again] = await importUsers(db, 'rozliczka', parseImport(file({ ...ala, name: 'Other', email: 'other@gmail.test' })))
    expect(again).toEqual({ local_id: 7, sub: first?.sub, created: false })
    expect((await users())[0]).toMatchObject({ name: 'Ala', email: 'ala@gmail.test' })
  })

  it('saves nothing in a dry run or when one user cannot be imported', async () => {
    expect(await importUsers(db, 'rozliczka', parseImport(file(ala, jan)), { dryRun: true })).toHaveLength(2)
    expect(await users()).toEqual([])
    await importUsers(db, 'rozliczka', parseImport(file(jan)))
    await db.updateTable('users').set({ disabled_at: new Date() }).execute()
    await expect(importUsers(db, 'rozliczka', parseImport(file(ala, jan)))).rejects.toThrow('User b-2 has a blocked')
    expect(await users()).toHaveLength(1)
    await expect(importUsers(db, 'other', parseImport(file(ala)))).rejects.toThrow('does not exist')
  })

  it('refuses files with mistakes and says where they are', () => {
    expect(() => parseImport('{')).toThrow('not valid JSON')
    expect(() => parseImport('[]')).toThrow('problems')
    expect(() => parseImport(file({ ...ala, google_sub: 'ala@gmail.test' }))).toThrow('0.google_sub: must be the Google account id')
    expect(() => parseImport(file(ala, { ...jan, google_sub: '1001' }))).toThrow('1.google_sub: is there twice')
    expect(() => parseImport(file(ala, { ...jan, local_id: 7 }))).toThrow('1.local_id: is there twice')
    expect(() => parseImport(file({ ...ala, admin: true }))).toThrow('admin')
  })

  it('works from the command line and never overwrites a result', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-import-'))
    try {
      const { host, port, database, user, password } = testDbConfig()
      const run = (...args: string[]) => execFileSync(process.execPath, ['apps/hub/src/cli/app.ts', 'import-users', ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DB_HOST: host, DB_PORT: String(port), DB_NAME: database, DB_USER: user, DB_PASSWORD: password },
      })
      const [input, output] = [join(dir, 'users.json'), join(dir, 'result.json')]
      writeFileSync(input, file(ala, jan))
      expect(run('rozliczka', input, output, '--dry-run')).toContain('nothing saved: 2 new accounts')
      expect(run('rozliczka', input, output)).toContain('2 new accounts, 0 already at the hub.')
      const results = JSON.parse(readFileSync(output, 'utf8')) as ImportResult[]
      expect(results.map((r) => r.local_id)).toEqual([7, 'b-2'])
      expect(() => run('rozliczka', input, output)).toThrow(/already exists/)
      expect(() => run('rozliczka', input)).toThrow(/Usage/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
