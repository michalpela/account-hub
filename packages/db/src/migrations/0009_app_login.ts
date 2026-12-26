import { sql, type Kysely } from 'kysely'

// FALSE for apps that work without the pepelke.com account: they are only listed, never OIDC clients.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps ADD COLUMN login BOOLEAN NOT NULL DEFAULT TRUE AFTER url`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps DROP COLUMN login`.execute(db)
}
