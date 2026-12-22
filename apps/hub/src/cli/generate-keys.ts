// npm run keys:generate - prints fresh secrets for the hub .env file. Nothing is saved.
import { generateCookieKey, generateSigningKey } from '../keys.ts'

const signing = await generateSigningKey()
console.log(`HUB_SIGNING_KEYS='${JSON.stringify({ keys: [signing] })}'`)
console.log(`COOKIE_KEYS=${generateCookieKey()}`)
