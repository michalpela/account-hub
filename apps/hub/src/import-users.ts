import { uuidToString, uuidv7, type Db } from '@account-hub/db'
import { LOCALES } from '@account-hub/i18n'
import { sql } from 'kysely'
import { z } from 'zod'

/** A user of a project that had its own Google login before. */
const ImportedUser = z.object({
  /** The user id in the project; only copied to the result. */
  local_id: z.union([z.string().min(1).max(100), z.number().int()]),
  /** The Google account id ("sub"): the same for every Google client, so it finds the right person. */
  google_sub: z.string().regex(/^\d{1,255}$/, 'must be the Google account id (digits)'),
  email: z.email().max(254).transform((email) => email.toLowerCase()),
  name: z.string().trim().min(1).transform((name) => name.slice(0, 100)),
  locale: z.enum(LOCALES).default('pl'),
}).strict()

const ImportFile = z.array(ImportedUser).min(1).max(10_000).superRefine((users, ctx) => {
  for (const field of ['local_id', 'google_sub'] as const) {
    const seen = new Set<string>()
    for (const [i, user] of users.entries()) {
      if (seen.has(String(user[field]))) ctx.addIssue({ code: 'custom', path: [i, field], message: 'is there twice' })
      seen.add(String(user[field]))
    }
  }
})

export type ImportedUser = z.output<typeof ImportedUser>
/** `sub` is the hub user id, which the project saves for the user with this `local_id`. */
export type ImportResult = { local_id: string | number; sub: string; created: boolean }

export function parseImport(text: string): ImportedUser[] {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('The user file is not valid JSON')
  }
  const result = ImportFile.safeParse(json)
  if (result.success) return result.data
  throw new Error(`The user file has problems:\n${result.error.issues.map((i) => `- ${i.path.join('.') || '(file)'}: ${i.message}`).join('\n')}`)
}

class DryRun extends Error {}

/**
 * Creates the missing hub accounts and marks everyone as a user of the app. Somebody who already has a hub
 * account keeps it unchanged. All or nothing; running it again gives the same ids. With `dryRun` nothing is saved.
 */
export async function importUsers(db: Db, appId: string, users: ImportedUser[], { dryRun = false } = {}): Promise<ImportResult[]> {
  const results: ImportResult[] = []
  try {
    await db.transaction().execute(async (trx) => {
      const app = await trx.selectFrom('apps').select('id').where('id', '=', appId).where('login', '=', 1).executeTakeFirst()
      if (!app) throw new Error(`App "${appId}" does not exist or has no login; add it first`)
      for (const user of users) {
        const existing = await trx.selectFrom('users').select(['id', 'disabled_at'])
          .where('google_sub', '=', user.google_sub).forUpdate().executeTakeFirst()
        if (existing?.disabled_at) throw new Error(`User ${String(user.local_id)} has a blocked or deleted hub account; nothing was imported`)
        const id = existing?.id ?? uuidv7()
        if (!existing) {
          await trx.insertInto('users').values({ id, google_sub: user.google_sub, email: user.email, name: user.name, locale: user.locale }).execute()
          await trx.insertInto('audit_log').values({ event: 'user.imported', user_id: id, app_id: appId }).execute()
        }
        // the app keeps data of this person, so an account deletion must reach it
        await sql`INSERT IGNORE INTO user_apps (user_id, app_id) VALUES (${id}, ${appId})`.execute(trx)
        results.push({ local_id: user.local_id, sub: uuidToString(id), created: !existing })
      }
      if (dryRun) throw new DryRun()
    })
  } catch (error) {
    if (!(error instanceof DryRun)) throw error
  }
  return results
}
