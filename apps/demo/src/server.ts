import { loadEnv } from '@account-hub/db'
import { createDemoApp } from './app.ts'
import { demoConfigFromEnv } from './config.ts'

loadEnv()
const config = demoConfigFromEnv()
createDemoApp(config).listen(config.port, '127.0.0.1', () => { console.log(`test page: ${config.baseUrl}`) })
