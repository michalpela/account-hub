import { createDb, loadEnv } from '@account-hub/db'
import { createHomeApp } from './app.ts'
import { homeConfigFromEnv } from './config.ts'

function main() {
  loadEnv()
  const config = homeConfigFromEnv()
  const db = createDb(config.db)
  const { app, auth } = createHomeApp({ config, db })
  app.listen(config.port, () => { console.log(`home: ${config.homeUrl} (port ${config.port})`) })
  // remove expired sessions once an hour
  setInterval(() => { auth.cleanup().catch((error: unknown) => { console.error('session cleanup failed', error) }) }, 3600_000).unref()
}

main()
