import { requestAccountDeletion, uuidFromString, type Db } from '@account-hub/db'
import { createLogger } from '@account-hub/web'
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from 'jose'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateAppKey, parseAppSpec, saveApp } from '../src/apps.ts'
import { cleanup, MAX_ATTEMPTS, retryDelay, runDeletions } from '../src/deletion.ts'
import { freshDb, insertUser, ISSUER, testConfig } from './helpers.ts'

let db: Db
let config: Awaited<ReturnType<typeof testConfig>>
let requests: { url: string; init: RequestInit | undefined }[] = []
let answer: () => Promise<Response> = () => Promise.resolve(new Response(null, { status: 204 }))
let logLines: string[] = []

const fakeFetch: typeof fetch = (input, init) => {
  requests.push({ url: input instanceof Request ? input.url : input.toString(), init })
  return answer()
}

beforeAll(async () => {
  db = await freshDb()
  config = await testConfig()
})
afterAll(async () => { await db.destroy() })
beforeEach(async () => {
  for (const table of ['oidc_store', 'audit_log', 'deletion_jobs', 'rate_limits', 'google_logins', 'api_replay', 'hub_sessions', 'hub_once', 'app_logins', 'user_apps', 'users', 'apps'] as const) {
    await db.deleteFrom(table).execute()
  }
  requests = []
  logLines = []
  answer = () => Promise.resolve(new Response(null, { status: 204 }))
  for (const [id, deleteUrl] of [['slots', 'https://slots.test/auth/hub/delete-user'], ['quiet', undefined]] as const) {
    const { publicJwk } = await generateAppKey(id)
    await saveApp(db, parseAppSpec(JSON.stringify({
      id, name: id, url: `https://${id}.test/`, redirect_uris: [`https://${id}.test/auth/callback`], jwks: { keys: [publicJwk] }, listed: false,
      ...(deleteUrl ? { delete_url: deleteUrl } : {}),
    })))
  }
})

const deps = (now?: () => Date) => ({
  db, issuer: ISSUER, signingKeys: config.signingKeys, fetch: fakeFetch,
  log: createLogger((line) => { logLines.push(line) }), ...(now ? { now } : {}),
})

async function userIn(...apps: string[]) {
  const sub = await insertUser(db)
  const id = uuidFromString(sub)
  for (const app of apps) await db.insertInto('app_logins').values({ user_id: id, app_id: app }).execute()
  return { sub, id }
}

const userExists = async (id: Buffer) => (await db.selectFrom('users').select('id').where('id', '=', id).execute()).length === 1

describe('deletion requests', () => {
  it('are queued only for projects with a delete_url, once', async () => {
    const { id } = await userIn('slots', 'quiet')
    expect(await requestAccountDeletion(db, id)).toBe(true)
    expect(await requestAccountDeletion(db, id)).toBe(false)
    expect(await db.selectFrom('deletion_jobs').select('app_id').execute()).toEqual([{ app_id: 'slots' }])
  })

  it('send a hub-signed token for one project and one user', async () => {
    const { sub, id } = await userIn('slots')
    await requestAccountDeletion(db, id)
    await runDeletions(deps())
    expect(requests).toHaveLength(1)
    const [request] = requests
    expect(request?.url).toBe('https://slots.test/auth/hub/delete-user')
    expect(request?.init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/jwt' } })
    const token = request?.init?.body as string
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: 'ES256', typ: 'account-deletion+jwt' })
    const publicKeys = { keys: config.signingKeys.keys.map((k) => ({ kty: k.kty, crv: k.crv, x: k.x, y: k.y, kid: k.kid, alg: k.alg })) } as JSONWebKeySet
    const { payload } = await jwtVerify(token, createLocalJWKSet(publicKeys), { issuer: ISSUER, audience: 'slots', typ: 'account-deletion+jwt' })
    expect(payload.sub).toBe(sub)
    expect(Number(payload.exp) - Number(payload.iat)).toBeLessThanOrEqual(300)
    expect(payload.jti).toEqual(expect.any(String))
  })

  it('delete at once a user whose projects have no delete_url', async () => {
    const { id } = await userIn('quiet')
    await requestAccountDeletion(db, id)
    expect(await runDeletions(deps())).toMatchObject({ sent: 0, deletedUsers: 1 })
    expect(await userExists(id)).toBe(false)
  })

  it('treat a redirect as a failure (no redirects to other addresses)', async () => {
    const { id } = await userIn('slots')
    await requestAccountDeletion(db, id)
    answer = () => Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }))
    expect(await runDeletions(deps())).toMatchObject({ retried: 1, done: 0 })
    expect((await db.selectFrom('deletion_jobs').select('last_error').executeTakeFirstOrThrow()).last_error).toBe('HTTP 302')
  })

  it('wait longer after each failure', () => {
    expect([1, 2, 3, 4].map(retryDelay)).toEqual([5, 10, 20, 40].map((m) => m * 60_000))
    expect(retryDelay(20)).toBe(24 * 3600_000)
  })

  it('give up after the last attempt, log an error and still delete the account', async () => {
    const { id } = await userIn('slots')
    await requestAccountDeletion(db, id)
    answer = () => Promise.reject(new TypeError('fetch failed'))
    let now = Date.now()
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect(await runDeletions(deps(() => new Date(now)))).toMatchObject({ retried: 1, deletedUsers: 0 })
      now += retryDelay(i) + 1000
    }
    expect(await userExists(id)).toBe(true)
    expect(await runDeletions(deps(() => new Date(now)))).toMatchObject({ failed: 1, deletedUsers: 1 })
    expect(await userExists(id)).toBe(false)
    const alert = logLines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l['level'] === 'error')
    expect(alert).toMatchObject({ message: 'account deletion not confirmed by app', app: 'slots', attempts: MAX_ATTEMPTS })
    const audit = await db.selectFrom('audit_log').select('details').where('event', '=', 'account.deleted').executeTakeFirstOrThrow()
    expect(audit.details).toBe('{"unconfirmed_apps":"slots"}')
  })

  it('do not delete users who are only blocked', async () => {
    const { id } = await userIn('slots')
    await db.updateTable('users').set({ disabled_at: new Date() }).where('id', '=', id).execute()
    expect(await runDeletions(deps())).toMatchObject({ deletedUsers: 0 })
    expect(await userExists(id)).toBe(true)
  })
})

describe('cleanup', () => {
  it('removes expired rows and old audit entries, and keeps the rest', async () => {
    const now = new Date()
    const past = new Date(now.getTime() - 1000)
    const future = new Date(now.getTime() + 60_000)
    await db.insertInto('rate_limits').values([{ bucket: 'old', hits: 1, reset_at: past }, { bucket: 'new', hits: 1, reset_at: future }]).execute()
    await db.insertInto('api_replay').values([{ jti_hash: Buffer.alloc(32, 1), expires_at: past }, { jti_hash: Buffer.alloc(32, 2), expires_at: future }]).execute()
    // created_at is set by the database, so the old entry is written with plain SQL
    await sql`INSERT INTO audit_log (event, created_at) VALUES ('old', ${new Date(now.getTime() - 91 * 24 * 3600_000)}), ('new', ${now})`.execute(db)
    await cleanup(db, now)
    expect((await db.selectFrom('rate_limits').select('bucket').execute()).map((r) => r.bucket)).toEqual(['new'])
    expect(await db.selectFrom('api_replay').select('jti_hash').execute()).toHaveLength(1)
    expect((await db.selectFrom('audit_log').select('event').execute()).map((r) => r.event)).toEqual(['new'])
  })
})
