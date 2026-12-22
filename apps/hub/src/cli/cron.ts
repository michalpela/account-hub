// node cron.js (npm run cron) – run every 5 minutes from the hosting cron. Sends account deletion requests
// to the projects, deletes finished accounts and removes expired data. Exit code 1 if a project did not
// confirm a deletion in time, so the cron mail works as an alert.
import { createDb, dbConfigFromEnv, loadEnv } from '@account-hub/db'
import { createLogger } from '@account-hub/web'
import { parseIssuer } from '../config.ts'
import { cleanup, runDeletions } from '../deletion.ts'
import { parseSigningKeys } from '../keys.ts'

async function main(): Promise<number> {
  loadEnv()
  const issuer = parseIssuer(process.env['ISSUER'] ?? '')
  const signingKeys = parseSigningKeys(process.env['HUB_SIGNING_KEYS'] ?? '')
  const log = createLogger()
  const db = createDb(dbConfigFromEnv())
  try {
    const run = await runDeletions({ db, issuer, signingKeys, log })
    await cleanup(db)
    if (run.sent || run.deletedUsers) log.info('cron finished', run)
    return run.failed ? 1 : 0
  } finally {
    await db.destroy()
  }
}

main().then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
