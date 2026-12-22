import mysql, { type Pool } from 'mysql2/promise'

export type DbConfig = {
  host: string
  port: number
  user: string
  password: string
  database: string
  socketPath?: string
}

type Env = Record<string, string | undefined>

/** Czyta DB_* (albo np. TEST_DB_* z prefiksem `TEST_`). Brak wymaganej wartości to błąd startu. */
export function dbConfigFromEnv(env: Env = process.env, prefix = ''): DbConfig {
  const read = (name: string) => env[`${prefix}DB_${name}`]
  const required = (name: string) => {
    const value = read(name)
    if (!value) throw new Error(`Brakuje ustawienia ${prefix}DB_${name}`)
    return value
  }
  const port = Number(read('PORT') ?? 3306)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Zły ${prefix}DB_PORT`)
  const socketPath = read('SOCKET')
  return {
    host: read('HOST') ?? 'localhost',
    port,
    user: required('USER'),
    password: required('PASSWORD'),
    database: required('NAME'),
    ...(socketPath ? { socketPath } : {}),
  }
}

export function createPool(config: DbConfig): Pool {
  return mysql.createPool({
    ...config,
    charset: 'utf8mb4_unicode_ci',
    timezone: 'Z', // UTC
    connectionLimit: 5, // hosting współdzielony: mało połączeń
    waitForConnections: true,
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
  })
}
