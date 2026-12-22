// npm run db:migrate [-- down]. Reads DB_* settings from .env (see loadEnv).
import { createDb, dbConfigFromEnv, loadEnv, migrateDown, migrateToLatest } from '../index.ts'

async function main(): Promise<number> {
  loadEnv()
  const direction = process.argv[2] ?? 'latest'
  if (direction !== 'latest' && direction !== 'down') {
    console.error('Usage: db:migrate [latest|down]')
    return 2
  }
  // going down drops tables with their data, so it needs explicit consent
  if (direction === 'down' && process.env['DB_ALLOW_DOWN'] !== 'true') {
    console.error('Migrating down requires DB_ALLOW_DOWN=true')
    return 2
  }
  const db = createDb(dbConfigFromEnv())
  try {
    const done = direction === 'down' ? await migrateDown(db) : await migrateToLatest(db)
    console.log(done.length ? done.join('\n') : 'Database is up to date.')
    return 0
  } finally {
    await db.destroy()
  }
}

main().then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
