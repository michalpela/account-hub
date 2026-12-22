import { createHash } from 'node:crypto'

export type StoredSession = {
  /** The local user id returned by onLogin. */
  userId: string
  /** The hub user id (OIDC sub), the same in every project. */
  sub: string
  /** When the user last logged in at the hub. */
  authTime: Date
  createdAt: Date
  /** Hard end of the session. */
  expiresAt: Date
  /** End of the session if the user does nothing. */
  idleExpiresAt: Date
  /** The ID token of the login; sent to the hub on logout as proof that the user started it. */
  idToken?: string | undefined
}

/**
 * Where a project keeps its sessions. Ids are given here already hashed (SHA-256, hex),
 * so a leaked table does not let anyone use the sessions.
 */
export interface SessionStore {
  create(idHash: string, session: StoredSession): Promise<void>
  get(idHash: string): Promise<StoredSession | undefined>
  touch(idHash: string, idleExpiresAt: Date): Promise<void>
  delete(idHash: string): Promise<void>
  /** Ends every session of a hub user (account deleted at the hub). */
  deleteBySub(sub: string): Promise<void>
  /** Remembers a one-time key (a token jti). Returns false if it was already used. */
  useOnce(keyHash: string, expiresAt: Date): Promise<boolean>
  /** Removes expired rows. */
  cleanup(now?: Date): Promise<void>
}

export const hashId = (id: string): string => createHash('sha256').update(id).digest('hex')

/** Keeps everything in memory: for tests and for trying things out, not for production. */
export function memoryStore(): SessionStore {
  const sessions = new Map<string, StoredSession>()
  const once = new Map<string, Date>()
  const done = <T>(value: T) => Promise.resolve(value)
  return {
    create: (idHash, session) => done(void sessions.set(idHash, { ...session })),
    get: (idHash) => {
      const s = sessions.get(idHash)
      return done(s ? { ...s } : undefined)
    },
    touch: (idHash, idleExpiresAt) => {
      const s = sessions.get(idHash)
      if (s) s.idleExpiresAt = idleExpiresAt
      return done(undefined)
    },
    delete: (idHash) => done(void sessions.delete(idHash)),
    deleteBySub: (sub) => {
      for (const [id, s] of sessions) if (s.sub === sub) sessions.delete(id)
      return done(undefined)
    },
    useOnce: (keyHash, expiresAt) => {
      const old = once.get(keyHash)
      if (old && old > new Date()) return done(false)
      once.set(keyHash, expiresAt)
      return done(true)
    },
    cleanup: (now = new Date()) => {
      for (const [id, s] of sessions) if (s.expiresAt <= now || s.idleExpiresAt <= now) sessions.delete(id)
      for (const [key, exp] of once) if (exp <= now) once.delete(key)
      return done(undefined)
    },
  }
}

/** Tables for sqlStore (MariaDB / MySQL). Dates are stored in UTC. */
export const SQL_SCHEMA = `
CREATE TABLE IF NOT EXISTS hub_sessions (
  id_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  sub CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  auth_time DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  idle_expires_at DATETIME(3) NOT NULL,
  id_token TEXT CHARACTER SET ascii COLLATE ascii_bin NULL,
  KEY hub_sessions_sub (sub),
  KEY hub_sessions_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS hub_once (
  key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  expires_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;
`

/** Runs one parameterized statement (placeholders are ?) and returns its rows, or nothing for writes. */
export type Query = (sql: string, params: unknown[]) => Promise<unknown>

type SessionRow = {
  user_id: string; sub: string; auth_time: Date; created_at: Date; expires_at: Date; idle_expires_at: Date; id_token: string | null
}

/**
 * A store in the project's own MariaDB/MySQL database (tables from SQL_SCHEMA).
 * The connection must use UTC (for mysql2: timezone 'Z'), like the hub does.
 */
export function sqlStore(query: Query): SessionStore {
  return {
    create: async (idHash, s) => {
      await query(
        'INSERT INTO hub_sessions (id_hash, user_id, sub, auth_time, created_at, expires_at, idle_expires_at, id_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [idHash, s.userId, s.sub, s.authTime, s.createdAt, s.expiresAt, s.idleExpiresAt, s.idToken ?? null],
      )
    },
    get: async (idHash) => {
      const rows = await query('SELECT user_id, sub, auth_time, created_at, expires_at, idle_expires_at, id_token FROM hub_sessions WHERE id_hash = ?', [idHash]) as SessionRow[]
      const row = rows[0]
      if (!row) return undefined
      return {
        userId: row.user_id, sub: row.sub, authTime: row.auth_time, createdAt: row.created_at,
        expiresAt: row.expires_at, idleExpiresAt: row.idle_expires_at, idToken: row.id_token ?? undefined,
      }
    },
    touch: async (idHash, idleExpiresAt) => {
      await query('UPDATE hub_sessions SET idle_expires_at = ? WHERE id_hash = ?', [idleExpiresAt, idHash])
    },
    delete: async (idHash) => { await query('DELETE FROM hub_sessions WHERE id_hash = ?', [idHash]) },
    deleteBySub: async (sub) => { await query('DELETE FROM hub_sessions WHERE sub = ?', [sub]) },
    useOnce: async (keyHash, expiresAt) => {
      // an expired row may be reused; a live one makes the insert fail
      await query('DELETE FROM hub_once WHERE key_hash = ? AND expires_at <= ?', [keyHash, new Date()])
      try {
        await query('INSERT INTO hub_once (key_hash, expires_at) VALUES (?, ?)', [keyHash, expiresAt])
        return true
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return false
        throw error
      }
    },
    cleanup: async (now = new Date()) => {
      await query('DELETE FROM hub_sessions WHERE expires_at <= ? OR idle_expires_at <= ?', [now, now])
      await query('DELETE FROM hub_once WHERE expires_at <= ?', [now])
    },
  }
}
