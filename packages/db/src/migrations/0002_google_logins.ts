import { sql, type Kysely } from 'kysely'

// A Google login in progress: one row per redirect to Google, deleted when Google sends the user back.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(`
    CREATE TABLE google_logins (
      state_hash      BINARY(32)   NOT NULL PRIMARY KEY,
      interaction_uid VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      code_verifier   VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      nonce           VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      expires_at      DATETIME(3)  NOT NULL,
      KEY google_logins_expires (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS google_logins`.execute(db)
}
