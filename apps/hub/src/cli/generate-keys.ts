// npm run keys:generate - prints fresh secrets for the hub .env file. Nothing is saved.
import { generateCookieKey, generateSigningKey } from '../keys.ts'

async function main() {
  const signing = await generateSigningKey()
  console.log(`HUB_SIGNING_KEYS='${JSON.stringify({ keys: [signing] })}'`)
  console.log(`COOKIE_KEYS=${generateCookieKey()}`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
