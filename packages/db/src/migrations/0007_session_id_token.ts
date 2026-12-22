import { sql, type Kysely } from 'kysely'

// The ID token of each home page session, sent to the hub on logout (id_token_hint).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE hub_sessions ADD COLUMN id_token TEXT CHARACTER SET ascii COLLATE ascii_bin NULL AFTER idle_expires_at`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE hub_sessions DROP COLUMN id_token`.execute(db)
}
