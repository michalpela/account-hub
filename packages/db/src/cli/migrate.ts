// npm run db:migrate [-- down]. Reads DB_* settings from .env in the repository root.
import { existsSync } from 'node:fs'
import { createDb, dbConfigFromEnv, migrateDown, migrateToLatest } from '../index.ts'

if (existsSync('.env')) process.loadEnvFile('.env')

const direction = process.argv[2] ?? 'latest'
if (direction !== 'latest' && direction !== 'down') {
  console.error('Usage: db:migrate [latest|down]')
  process.exit(2)
}
// going down drops tables with their data, so it needs explicit consent
if (direction === 'down' && process.env['DB_ALLOW_DOWN'] !== 'true') {
  console.error('Migrating down requires DB_ALLOW_DOWN=true')
  process.exit(2)
}

const db = createDb(dbConfigFromEnv())
try {
  const done = direction === 'down' ? await migrateDown(db) : await migrateToLatest(db)
  console.log(done.length ? done.join('\n') : 'Database is up to date.')
} finally {
  await db.destroy()
}
