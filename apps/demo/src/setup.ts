// npm run demo:setup - registers the test page at the local hub, for administrators only at first.
// The key and the cookie secret are added to the local .env; running it again keeps them.
import { randomBytes } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createDb, dbConfigFromEnv, loadEnv } from '@account-hub/db'
import { generateAppKey, parseAppSpec, saveApp } from '../../hub/src/apps.ts'
import { demoConfigFromEnv } from './config.ts'

async function main() {
  loadEnv()
  if (!process.env['DEMO_CLIENT_KEY']) {
    const key = JSON.stringify((await generateAppKey('demo')).privateJwk)
    const secret = randomBytes(32).toString('base64url')
    // checks that everything is local before anything is written
    demoConfigFromEnv({ ...process.env, DEMO_CLIENT_KEY: key, DEMO_COOKIE_SECRET: secret })
    appendFileSync('.env', `\n# Test page (npm run dev:demo), made by npm run demo:setup\nDEMO_CLIENT_KEY='${key}'\nDEMO_COOKIE_SECRET=${secret}\n`)
    Object.assign(process.env, { DEMO_CLIENT_KEY: key, DEMO_COOKIE_SECRET: secret })
    console.log('Added DEMO_CLIENT_KEY and DEMO_COOKIE_SECRET to .env')
  }
  const { baseUrl, clientKey } = demoConfigFromEnv()
  const { kty, crv, x, y, kid } = JSON.parse(clientKey) as Record<string, string>
  const db = createDb(dbConfigFromEnv())
  try {
    const update = await db.selectFrom('apps').select('id').where('id', '=', 'demo').executeTakeFirst() !== undefined
    const done = await saveApp(db, parseAppSpec(JSON.stringify({
      id: 'demo', name: { pl: 'Strona testowa', en: 'Test page' },
      description: { pl: 'Tylko dla osób z dostępem', en: 'Only for people with access' },
      url: `${baseUrl}/`, redirect_uris: [`${baseUrl}/auth/callback`], post_logout_redirect_uris: [`${baseUrl}/`],
      jwks: { keys: [{ kty, crv, x, y, kid }] },
      privacy: { pl: 'Strona testowa nie zapisuje żadnych danych na stałe.', en: 'The test page does not store any data permanently.' },
      ...(update ? {} : { access: 'admins' }), // later the choice from the panel stays
    })), { update })
    console.log(`App "demo" ${done}.`)
  } finally {
    await db.destroy()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
