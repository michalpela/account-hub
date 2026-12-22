import { CompiledQuery, Kysely, MysqlDialect } from 'kysely'
import { createPool } from 'mysql2'
import type { DbConfig } from './config.ts'
import type { Database } from './schema.ts'

export type Db = Kysely<Database>

export function createDb(config: DbConfig): Db {
  const pool = createPool({
    ...config,
    charset: 'utf8mb4_unicode_ci',
    timezone: 'Z', // UTC
    dateStrings: false,
    jsonStrings: true, // JSON always as text; validate it where it is used
    connectionLimit: 5, // shared hosting: few connections
    waitForConnections: true,
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
  })
  return new Kysely<Database>({
    dialect: new MysqlDialect({
      pool,
      // every connection uses UTC and strict mode, whatever the server defaults are
      onCreateConnection: async (connection) => {
        await connection.executeQuery(CompiledQuery.raw(
          "SET time_zone = '+00:00', sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'",
        ))
      },
    }),
  })
}
