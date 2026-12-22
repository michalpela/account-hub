export type DbConfig = {
  host: string
  port: number
  user: string
  password: string
  database: string
  socketPath?: string
}

type Env = Record<string, string | undefined>

/** Reads DB_* (or e.g. TEST_DB_* with prefix `TEST_`). A missing required value stops the app. */
export function dbConfigFromEnv(env: Env = process.env, prefix = ''): DbConfig {
  const read = (name: string) => env[`${prefix}DB_${name}`]
  const required = (name: string) => {
    const value = read(name)
    if (!value) throw new Error(`Missing setting ${prefix}DB_${name}`)
    return value
  }
  const port = Number(read('PORT') ?? 3306)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid ${prefix}DB_PORT`)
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
