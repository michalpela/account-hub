import { sql, type Kysely } from 'kysely'

// Sessions of the home page (pepelke.com), which uses @account-hub/auth-client with this database.
// The same tables as SQL_SCHEMA in auth-client; a test checks that they match.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(`
    CREATE TABLE hub_sessions (
      id_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      sub CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      auth_time DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      idle_expires_at DATETIME(3) NOT NULL,
      KEY hub_sessions_sub (sub),
      KEY hub_sessions_expires (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).execute(db)
  await sql.raw(`
    CREATE TABLE hub_once (
      key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      expires_at DATETIME(3) NOT NULL
    ) ENGINE=InnoDB`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS hub_once`.execute(db)
  await sql`DROP TABLE IF EXISTS hub_sessions`.execute(db)
}
