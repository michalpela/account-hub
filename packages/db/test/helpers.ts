import { sql } from 'kysely'
import { createDb, dbConfigFromEnv, migrateToLatest, type Db } from '../src/index.ts'

export function testDbConfig() {
  const config = dbConfigFromEnv({
    TEST_DB_HOST: '127.0.0.1',
    TEST_DB_PORT: '3307',
    TEST_DB_USER: 'hub',
    TEST_DB_PASSWORD: 'hub-local-only',
    TEST_DB_NAME: 'account_hub_test',
    ...process.env,
  }, 'TEST_')
  if (!config.database.endsWith('_test')) {
    throw new Error('Tests delete data: the test database name must end with _test')
  }
  return config
}

export const createTestDb = () => createDb(testDbConfig())

/** Drops every table in the test database (including the Kysely migration tables). */
export async function dropAllTables(db: Db): Promise<void> {
  await db.connection().execute(async (conn) => {
    const { rows } = await sql<{ name: string }>`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`.execute(conn)
    await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(conn)
    try {
      for (const { name } of rows) await sql`DROP TABLE ${sql.id(name)}`.execute(conn)
    } finally {
      await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(conn)
    }
  })
}

export async function freshTestDb(): Promise<Db> {
  const db = createTestDb()
  await dropAllTables(db)
  await migrateToLatest(db)
  return db
}
