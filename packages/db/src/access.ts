import { sql, type RawBuilder, type SqlBool } from 'kysely'
import type { Db } from './db.ts'
import type { AppAccess } from './schema.ts'

export const APP_ACCESS = ['everyone', 'admins', 'selected'] as const satisfies readonly AppAccess[]

/** How long an invite waits for the first login; also stated in the privacy policy. */
export const INVITE_DAYS = 90

/** The one rule of who may use an app, as a condition for queries on `apps`. Without a user: a visitor. */
export function mayUseApp(user: { id: Buffer; admin: boolean } | undefined): RawBuilder<SqlBool> {
  if (!user) return sql<SqlBool>`apps.access = 'everyone'`
  if (user.admin) return sql<SqlBool>`TRUE`
  return sql<SqlBool>`(apps.access = 'everyone' OR (apps.access = 'selected' AND EXISTS (
    SELECT 1 FROM app_access WHERE app_access.app_id = apps.id AND app_access.user_id = ${user.id})))`
}

/** True if this active user may log in to this active app now. */
export async function canUseApp(db: Db, userId: Buffer, appId: string): Promise<boolean> {
  const user = await db.selectFrom('users').select(['id', 'admin'])
    .where('id', '=', userId).where('disabled_at', 'is', null).executeTakeFirst()
  if (!user) return false
  const app = await db.selectFrom('apps').select('apps.id')
    .where('apps.id', '=', appId).where('apps.login', '=', 1).where('apps.disabled_at', 'is', null)
    .where(mayUseApp({ id: user.id, admin: user.admin !== 0 })).executeTakeFirst()
  return app !== undefined
}

/** Lower case, as the hub keeps the addresses from Google; undefined if it is not an email address. */
export function normalizeEmail(text: string): string | undefined {
  const email = text.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]{2,}$/.test(email) ? email : undefined
}

export async function grantAccess(db: Db, appId: string, userId: Buffer): Promise<void> {
  await sql`INSERT IGNORE INTO app_access (app_id, user_id) VALUES (${appId}, ${userId})`.execute(db)
}

export async function inviteToApp(db: Db, appId: string, email: string, now = new Date()): Promise<void> {
  const expires_at = new Date(now.getTime() + INVITE_DAYS * 24 * 3600 * 1000)
  await db.insertInto('app_invites').values({ app_id: appId, email, expires_at }).onDuplicateKeyUpdate({ expires_at }).execute()
}

/**
 * Turns the invites of an address into access of the user who has just logged in with it (Google has
 * confirmed the address). From then on only the user id counts. Returns the ids of the apps.
 */
export async function claimInvites(db: Db, userId: Buffer, email: string): Promise<string[]> {
  const invited = await db.selectFrom('app_invites').select('app_id').where('email', '=', email).limit(1).executeTakeFirst()
  if (!invited) return []
  return db.transaction().execute(async (trx) => {
    const invites = await trx.selectFrom('app_invites').select(['app_id', 'expires_at']).where('email', '=', email).forUpdate().execute()
    const valid = invites.filter((i) => i.expires_at > new Date()).map((i) => i.app_id)
    for (const appId of valid) await grantAccess(trx, appId, userId)
    await trx.deleteFrom('app_invites').where('email', '=', email).execute()
    return valid
  })
}

/** Gives or takes the administrator role. The user must have logged in before; the address must be exact. */
export async function setAdmin(db: Db, address: string, admin: boolean): Promise<void> {
  const email = normalizeEmail(address)
  if (!email) throw new Error(`"${address}" is not an email address`)
  const found = await db.selectFrom('users').select(['id', 'email']).where('email', '=', email).where('disabled_at', 'is', null).execute()
  const users = found.filter((u) => u.email === email) // the column ignores accents
  const [user] = users
  if (!user) throw new Error(`No active user with the address ${email}; the person must log in first`)
  if (users.length > 1) throw new Error(`More than one user has the address ${email}`)
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('users').set({ admin }).where('id', '=', user.id).execute()
    await trx.insertInto('audit_log').values({ event: admin ? 'admin.added' : 'admin.removed', user_id: user.id }).execute()
  })
}
