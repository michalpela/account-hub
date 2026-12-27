import { uuidFromString, type Db } from '@account-hub/db'
import type { Logger } from '@account-hub/web'

export type AuditEntry = {
  event:
    | 'user.created' | 'login.succeeded' | 'login.failed' | 'token.issued' | 'token.failed'
    | 'logout' | 'rate_limited' | 'member.added' | 'member.removed' | 'api.refused'
    | 'access.granted' | 'access.refused'
  userId?: string | undefined
  appId?: string | undefined
  ip?: string | undefined
  /** Only plain facts such as a reason or an error code; never tokens, codes or other secrets. */
  details?: Record<string, string | number | boolean> | undefined
}

/** Returns the write, so tests can wait for it; request handlers do not wait. */
export type Audit = (entry: AuditEntry) => Promise<void>

/** Writes audit entries in the background; a failed write is logged and never breaks the request. */
export function createAudit(db: Db, log: Logger): Audit {
  return (entry) => {
    let userId: Buffer | null
    try {
      userId = entry.userId ? uuidFromString(entry.userId) : null
    } catch {
      userId = null
    }
    return db.insertInto('audit_log').values({
      event: entry.event,
      user_id: userId,
      app_id: entry.appId?.slice(0, 40) ?? null,
      ip: entry.ip?.slice(0, 45) ?? null,
      details: entry.details ? JSON.stringify(entry.details) : null,
    }).execute().then(() => undefined, (error: unknown) => { log.error('audit write failed', error, { event: entry.event }) })
  }
}
