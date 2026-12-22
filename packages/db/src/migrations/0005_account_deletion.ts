import { sql, type Kysely } from 'kysely'

// Marks a user who asked to delete the account (disabled_at alone may also mean "blocked").
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE users ADD COLUMN deletion_requested_at DATETIME(3) NULL AFTER disabled_at`.execute(db)
  await sql`CREATE INDEX users_deletion_requested ON users (deletion_requested_at)`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX users_deletion_requested ON users`.execute(db)
  await sql`ALTER TABLE users DROP COLUMN deletion_requested_at`.execute(db)
}
