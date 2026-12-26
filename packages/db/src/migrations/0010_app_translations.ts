import { sql, type Kysely } from 'kysely'

// The app name and description per language. NULL: the plain name and description are used for every language.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps ADD COLUMN translations JSON NULL AFTER description`.execute(db)
  await sql`ALTER TABLE apps ADD CONSTRAINT apps_translations_object
    CHECK (translations IS NULL OR (JSON_VALID(translations) AND JSON_TYPE(translations) = 'OBJECT'))`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE apps DROP CONSTRAINT apps_translations_object`.execute(db)
  await sql`ALTER TABLE apps DROP COLUMN translations`.execute(db)
}
