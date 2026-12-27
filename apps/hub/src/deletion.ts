import { randomUUID } from 'node:crypto'
import { AUDIT_RETENTION_DAYS, deleteOidcDataOf, uuidToString, type Db } from '@account-hub/db'
import type { Logger } from '@account-hub/web'
import { importJWK, SignJWT, type JWK } from 'jose'
import { sql } from 'kysely'
import type { SigningKeys } from './keys.ts'

export const DELETION_TOKEN_TYPE = 'account-deletion+jwt'
export const MAX_ATTEMPTS = 10
const FIRST_RETRY_MS = 5 * 60 * 1000
const MAX_RETRY_MS = 24 * 3600 * 1000

/** Wait before the next try: 5 min, 10 min, 20 min, ... at most a day. */
export const retryDelay = (attempts: number): number => Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), MAX_RETRY_MS)

type Deps = { db: Db; issuer: string; signingKeys: SigningKeys; log: Logger; fetch?: typeof fetch; now?: () => Date }

/** The token a project gets at its delete_url: signed by the hub, for one project, one user, once. */
export async function deletionToken(issuer: string, signingKeys: SigningKeys, appId: string, sub: string): Promise<string> {
  const jwk = signingKeys.keys[0] as JWK
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: String(jwk.kid), typ: DELETION_TOKEN_TYPE })
    .setIssuer(issuer).setAudience(appId).setSubject(sub)
    .setJti(randomUUID()).setIssuedAt().setExpirationTime('5m')
    .sign(await importJWK(jwk, 'ES256'))
}

export type DeletionRun = { sent: number; done: number; retried: number; failed: number; deletedUsers: number }

/**
 * Sends the due deletion requests to the projects, then deletes the accounts that have no requests left.
 * A request that keeps failing is given up after MAX_ATTEMPTS and logged as an error (an alert in the cron mail).
 */
export async function runDeletions({ db, issuer, signingKeys, log, fetch: fetchImpl = fetch, now = () => new Date() }: Deps, batch = 50): Promise<DeletionRun> {
  const run: DeletionRun = { sent: 0, done: 0, retried: 0, failed: 0, deletedUsers: 0 }
  const jobs = await db.selectFrom('deletion_jobs')
    .innerJoin('apps', 'apps.id', 'deletion_jobs.app_id')
    .select(['deletion_jobs.id', 'deletion_jobs.user_id', 'deletion_jobs.app_id', 'deletion_jobs.attempts', 'apps.delete_url'])
    .where('deletion_jobs.status', '=', 'pending').where('deletion_jobs.next_attempt_at', '<=', now())
    .orderBy('deletion_jobs.next_attempt_at').limit(batch).execute()

  for (const job of jobs) {
    run.sent++
    const sub = uuidToString(job.user_id)
    let error: string | undefined
    if (!job.delete_url) {
      error = 'the app has no delete_url'
    } else {
      try {
        const response = await fetchImpl(job.delete_url, {
          method: 'POST',
          headers: { 'content-type': 'application/jwt' },
          body: await deletionToken(issuer, signingKeys, job.app_id, sub),
          // only the configured address: no redirects to somewhere else
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        })
        if (response.status < 200 || response.status >= 300) error = `HTTP ${String(response.status)}`
        await response.body?.cancel()
      } catch (e) {
        error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : 'request failed'
      }
    }
    if (!error) {
      run.done++
      await db.updateTable('deletion_jobs').set({ status: 'done', last_error: null }).where('id', '=', job.id).execute()
      continue
    }
    const attempts = job.attempts + 1
    if (attempts >= MAX_ATTEMPTS) {
      run.failed++
      log.error('account deletion not confirmed by app', undefined, { app: job.app_id, attempts, reason: error })
      await db.updateTable('deletion_jobs').set({ status: 'failed', attempts, last_error: error.slice(0, 500) }).where('id', '=', job.id).execute()
    } else {
      run.retried++
      log.warn('account deletion will be retried', { app: job.app_id, attempts, reason: error })
      await db.updateTable('deletion_jobs').set({
        attempts, last_error: error.slice(0, 500), next_attempt_at: new Date(now().getTime() + retryDelay(attempts)),
      }).where('id', '=', job.id).execute()
    }
  }

  run.deletedUsers = await finishDeletions(db)
  return run
}

/** Deletes the users whose deletion was requested and who have no pending requests left. */
export async function finishDeletions(db: Db): Promise<number> {
  const ready = await db.selectFrom('users').select('id')
    .where('deletion_requested_at', 'is not', null)
    .where((eb) => eb.not(eb.exists(
      eb.selectFrom('deletion_jobs').select('deletion_jobs.id')
        .whereRef('deletion_jobs.user_id', '=', 'users.id').where('deletion_jobs.status', '=', 'pending'),
    )))
    .execute()
  for (const { id } of ready) {
    const failed = await db.selectFrom('deletion_jobs').select('app_id').where('user_id', '=', id).where('status', '=', 'failed').execute()
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('deletion_jobs').where('user_id', '=', id).execute()
      await trx.deleteFrom('users').where('id', '=', id).execute() // user_apps and app_logins go with it
      await trx.insertInto('audit_log').values({
        event: 'account.deleted', user_id: id,
        details: JSON.stringify({ unconfirmed_apps: failed.map((f) => f.app_id).join(',') }),
      }).execute()
    })
    await deleteOidcDataOf(db, uuidToString(id))
  }
  return ready.length
}

/** Removes expired rows: OIDC data, logins in progress, limits, one-time keys, invites, sessions and old audit entries. */
export async function cleanup(db: Db, now = new Date()): Promise<void> {
  await db.deleteFrom('oidc_store').where('expires_at', '<=', now).execute()
  await db.deleteFrom('google_logins').where('expires_at', '<=', now).execute()
  await db.deleteFrom('rate_limits').where('reset_at', '<=', now).execute()
  await db.deleteFrom('api_replay').where('expires_at', '<=', now).execute()
  await db.deleteFrom('app_invites').where('expires_at', '<=', now).execute()
  await db.deleteFrom('hub_once').where('expires_at', '<=', now).execute()
  await db.deleteFrom('hub_sessions').where((eb) => eb.or([eb('expires_at', '<=', now), eb('idle_expires_at', '<=', now)])).execute()
  await sql`DELETE FROM audit_log WHERE created_at < ${new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 3600 * 1000)}`.execute(db)
}
