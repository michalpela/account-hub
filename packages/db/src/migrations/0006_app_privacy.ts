import { sql, type Kysely } from 'kysely'

// What each app stores, in every language, shown on the privacy policy page.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps ADD COLUMN privacy JSON NULL AFTER description`.execute(db)
  await sql`ALTER TABLE apps ADD CONSTRAINT apps_privacy_json CHECK (privacy IS NULL OR JSON_VALID(privacy))`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps DROP CONSTRAINT apps_privacy_json`.execute(db)
  await sql`ALTER TABLE apps DROP COLUMN privacy`.execute(db)
}
