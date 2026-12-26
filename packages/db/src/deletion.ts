import { sql } from 'kysely'
import { localizeApps } from './app-text.ts'
import type { Db } from './db.ts'
import { uuidToString } from './uuid.ts'

/** How long audit log entries (with IP addresses) are kept; also stated in the privacy policy. */
export const AUDIT_RETENTION_DAYS = 90

/** Projects that may keep data of the user: those the user logged in to or is a member of. Names are in the given language. */
export async function appsOfUser(db: Db, userId: Buffer, locale = 'en'): Promise<{ id: string; name: string; deleteUrl: string | null }[]> {
  const rows = await db.selectFrom('apps')
    .select(['apps.id', 'apps.name', 'apps.translations', 'apps.delete_url'])
    .where((eb) => eb.or([
      eb('apps.id', 'in', eb.selectFrom('user_apps').select('app_id').where('user_id', '=', userId)),
      eb('apps.id', 'in', eb.selectFrom('app_logins').select('app_id').where('user_id', '=', userId)),
    ]))
    .execute()
  return localizeApps(rows, locale).map((r) => ({ id: r.id, name: r.name, deleteUrl: r.delete_url }))
}

/** Removes the hub sessions, grants and codes of a user (oidc-provider keeps accountId in the payload). */
export async function deleteOidcDataOf(db: Db, sub: string): Promise<void> {
  await sql`DELETE FROM oidc_store WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.accountId')) = ${sub}`.execute(db)
}

/**
 * Starts the deletion of an account: blocks it at once, ends every session (hub and home page) and
 * queues a deletion request for each project that has a delete_url. The cron job does the rest.
 * Returns false if the user does not exist or the deletion was already requested.
 */
export async function requestAccountDeletion(db: Db, userId: Buffer, ip?: string): Promise<boolean> {
  const sub = uuidToString(userId)
  const started = await db.transaction().execute(async (trx) => {
    const user = await trx.selectFrom('users').select(['deletion_requested_at']).where('id', '=', userId).forUpdate().executeTakeFirst()
    if (!user || user.deletion_requested_at) return false
    const now = new Date()
    await trx.updateTable('users')
      .set((eb) => ({ disabled_at: eb.fn.coalesce('disabled_at', eb.val(now)), deletion_requested_at: now }))
      .where('id', '=', userId).execute()
    await trx.deleteFrom('hub_sessions').where('sub', '=', sub).execute()
    const apps = (await appsOfUser(trx, userId)).filter((a) => a.deleteUrl)
    for (const app of apps) {
      // the start time comes from this clock, as the cron compares it with its own clock
      await sql`INSERT IGNORE INTO deletion_jobs (user_id, app_id, next_attempt_at) VALUES (${userId}, ${app.id}, ${now})`.execute(trx)
    }
    await trx.insertInto('audit_log').values({
      event: 'account.deletion_requested', user_id: userId, ip: ip?.slice(0, 45) ?? null,
      details: JSON.stringify({ apps: apps.length }),
    }).execute()
    return true
  })
  if (started) await deleteOidcDataOf(db, sub)
  return started
}
