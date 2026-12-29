import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { migrateDown, migrateToLatest, uuidv7, type Db, type NewApp } from '../src/index.ts'
import { freshTestDb } from './helpers.ts'

let db: Db

beforeAll(async () => {
  db = await freshTestDb()
})
afterAll(() => db.destroy())

const app = (over: Partial<NewApp> = {}): NewApp => ({
  id: 'slots',
  name: 'Slot',
  url: 'https://slots.pepelke.com',
  redirect_uris: JSON.stringify(['https://slots.pepelke.com/auth/callback']),
  jwks: JSON.stringify({ keys: [] }),
  ...over,
})

const user = () => ({ id: uuidv7(), google_sub: `g-${Math.random()}`, email: 'a@example.com', name: 'Ala', locale: 'pl' })

beforeEach(async () => {
  for (const table of ['user_apps', 'deletion_jobs', 'audit_log', 'oidc_store', 'rate_limits', 'users', 'apps'] as const) {
    await db.deleteFrom(table).execute()
  }
})

describe('connection', () => {
  it('uses MariaDB 10.11, UTF-8, UTC and strict mode', async () => {
    const { rows } = await sql<{ version: string; charset: string; tz: string; mode: string }>`
      SELECT VERSION() AS version, @@character_set_server AS charset, @@session.time_zone AS tz, @@session.sql_mode AS mode`.execute(db)
    expect(rows[0]?.version).toMatch(/^10\.11\./)
    expect(rows[0]?.charset).toBe('utf8mb4')
    expect(rows[0]?.tz).toBe('+00:00')
    expect(rows[0]?.mode).toContain('STRICT_ALL_TABLES')
  })

  it('rejects many statements in one query', async () => {
    await expect(sql.raw('SELECT 1; SELECT 2').execute(db)).rejects.toThrow()
  })
})

describe('migrations', () => {
  it('go down and up again without errors', async () => {
    expect(await migrateDown(db)).toEqual(['- 0012_app_icons'])
    expect(await migrateDown(db)).toEqual(['- 0011_app_access'])
    expect(await migrateDown(db)).toEqual(['- 0010_app_translations'])
    expect(await migrateDown(db)).toEqual(['- 0009_app_login'])
    expect(await migrateDown(db)).toEqual(['- 0008_user_given_name'])
    expect(await migrateDown(db)).toEqual(['- 0007_session_id_token'])
    expect(await migrateDown(db)).toEqual(['- 0006_app_privacy'])
    expect(await migrateDown(db)).toEqual(['- 0005_account_deletion'])
    expect(await migrateDown(db)).toEqual(['- 0004_home_sessions'])
    expect(await migrateDown(db)).toEqual(['- 0003_members_api'])
    expect(await migrateDown(db)).toEqual(['- 0002_google_logins'])
    expect(await migrateDown(db)).toEqual(['- 0001_initial'])
    expect(await migrateToLatest(db)).toEqual(['+ 0001_initial', '+ 0002_google_logins', '+ 0003_members_api', '+ 0004_home_sessions', '+ 0005_account_deletion', '+ 0006_app_privacy', '+ 0007_session_id_token', '+ 0008_user_given_name', '+ 0009_app_login', '+ 0010_app_translations', '+ 0011_app_access', '+ 0012_app_icons'])
    expect(await migrateToLatest(db)).toEqual([])
  }, 30_000) // every migration twice: slow on a busy computer

  it('keep the apps from before the login column as apps with login', async () => {
    for (let i = 0; i < 4; i++) await migrateDown(db)
    await db.insertInto('apps').values(app()).execute()
    expect(await migrateToLatest(db)).toEqual(['+ 0009_app_login', '+ 0010_app_translations', '+ 0011_app_access', '+ 0012_app_icons'])
    expect((await db.selectFrom('apps').select(['login', 'access']).executeTakeFirstOrThrow())).toEqual({ login: 1, access: 'everyone' })
  }, 30_000)
})

describe('users', () => {
  it('saves and reads a user with a UUID and Polish characters', async () => {
    const u = { ...user(), name: 'Zażółć Gęślą 🙂' }
    await db.insertInto('users').values(u).execute()
    const row = await db.selectFrom('users').selectAll().where('id', '=', u.id).executeTakeFirstOrThrow()
    expect(row.id.equals(u.id)).toBe(true)
    expect(row.name).toBe('Zażółć Gęślą 🙂')
    expect(row.created_at).toBeInstanceOf(Date)
  })

  it('keeps google_sub unique and case-sensitive', async () => {
    await db.insertInto('users').values({ ...user(), google_sub: 'abc' }).execute()
    await expect(db.insertInto('users').values({ ...user(), google_sub: 'abc' }).execute()).rejects.toThrow(/Duplicate/)
    await db.insertInto('users').values({ ...user(), google_sub: 'ABC' }).execute()
  })

  it('accepts locale tags like pl and en-GB and rejects other text', async () => {
    await db.insertInto('users').values({ ...user(), locale: 'en-GB' }).execute()
    for (const locale of ['', 'PL', 'polski', 'en_GB', 'en-gb', 'pl;']) {
      await expect(db.insertInto('users').values({ ...user(), locale }).execute()).rejects.toThrow()
    }
  })

  it('rejects a name that is too long instead of cutting it', async () => {
    await expect(db.insertInto('users').values({ ...user(), name: 'x'.repeat(101) }).execute()).rejects.toThrow()
  })
})

describe('apps', () => {
  it('saves an app with default values', async () => {
    await db.insertInto('apps').values(app()).execute()
    const row = await db.selectFrom('apps').selectAll().executeTakeFirstOrThrow()
    expect(JSON.parse(row.redirect_uris)).toEqual(['https://slots.pepelke.com/auth/callback'])
    expect(JSON.parse(row.post_logout_redirect_uris)).toEqual([])
    expect(row.scopes).toBe('openid profile')
    expect(row.listed).toBe(1)
    expect(row.login).toBe(1)
  })

  it('rejects an invalid app id', async () => {
    for (const id of ['Slots', 's', '1slots', 'slo ts', 'slots;']) {
      await expect(db.insertInto('apps').values(app({ id })).execute()).rejects.toThrow()
    }
  })

  it('rejects redirect_uris that are not a JSON array', async () => {
    for (const redirect_uris of ['nie json', '"https://a"', '{"a":1}']) {
      await expect(db.insertInto('apps').values(app({ redirect_uris })).execute()).rejects.toThrow()
    }
  })

  it('rejects translations that are not a JSON object', async () => {
    await expect(db.insertInto('apps').values(app({ translations: '[]' })).execute()).rejects.toThrow()
  })

  it('rejects jwks that is not a JSON object', async () => {
    await expect(db.insertInto('apps').values(app({ jwks: '[]' })).execute()).rejects.toThrow()
  })
})

describe('user_apps', () => {
  it('is deleted together with the user', async () => {
    const u = user()
    await db.insertInto('apps').values(app()).execute()
    await db.insertInto('users').values(u).execute()
    await db.insertInto('user_apps').values({ user_id: u.id, app_id: 'slots' }).execute()
    await db.deleteFrom('users').where('id', '=', u.id).execute()
    expect(await db.selectFrom('user_apps').selectAll().execute()).toEqual([])
  })

  it('blocks deleting an app that has users', async () => {
    const u = user()
    await db.insertInto('apps').values(app()).execute()
    await db.insertInto('users').values(u).execute()
    await db.insertInto('user_apps').values({ user_id: u.id, app_id: 'slots' }).execute()
    await expect(db.deleteFrom('apps').where('id', '=', 'slots').execute()).rejects.toThrow(/foreign key/i)
  })

  it('rejects an app that does not exist', async () => {
    const u = user()
    await db.insertInto('users').values(u).execute()
    await expect(db.insertInto('user_apps').values({ user_id: u.id, app_id: 'nie-ma' }).execute()).rejects.toThrow(/foreign key/i)
  })
})

describe('oidc_store', () => {
  it('accepts only a JSON object as payload', async () => {
    const row = { model: 'Session', id_hash: Buffer.alloc(32, 1), payload: '{"uid":"x"}' }
    await db.insertInto('oidc_store').values(row).execute()
    await expect(db.insertInto('oidc_store').values({ ...row, id_hash: Buffer.alloc(32, 2), payload: '[]' }).execute()).rejects.toThrow()
  })
})

describe('deletion_jobs', () => {
  it('allows one job per user and app', async () => {
    await db.insertInto('apps').values(app()).execute()
    const job = { user_id: uuidv7(), app_id: 'slots' }
    await db.insertInto('deletion_jobs').values(job).execute()
    await expect(db.insertInto('deletion_jobs').values(job).execute()).rejects.toThrow(/Duplicate/)
    const row = await db.selectFrom('deletion_jobs').selectAll().executeTakeFirstOrThrow()
    expect(row.status).toBe('pending')
    expect(row.attempts).toBe(0)
  })
})

describe('audit_log', () => {
  it('saves an event without a user and rejects details that are not an object', async () => {
    await db.insertInto('audit_log').values({ event: 'login.failed', ip: '203.0.113.7', details: '{"reason":"x"}' }).execute()
    await expect(db.insertInto('audit_log').values({ event: 'x', details: '"tekst"' }).execute()).rejects.toThrow()
  })
})
