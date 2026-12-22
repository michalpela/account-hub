import { sql, type Kysely } from 'kysely'

// The first name from Google (given_name), e.g. for "Hello, Ala" on the home page.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE users ADD COLUMN given_name VARCHAR(100) NULL AFTER name`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE users DROP COLUMN given_name`.execute(db)
}
