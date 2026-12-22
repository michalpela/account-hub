import { createDb, loadEnv } from '@account-hub/db'
import { createHubApp } from './app.ts'
import { hubConfigFromEnv } from './config.ts'

function main() {
  loadEnv()
  const config = hubConfigFromEnv()
  const db = createDb(config.db)
  const app = createHubApp({ config, db })
  app.listen(config.port, () => { console.log(`hub: ${config.issuer} (port ${config.port})`) })
}

main()
