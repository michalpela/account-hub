import { randomBytes } from 'node:crypto'
import { exportJWK, generateKeyPair, type JWK } from 'jose'
import { z } from 'zod'

const PrivateEcJwk = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  alg: z.literal('ES256'),
  use: z.literal('sig'),
  kid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  x: z.string(),
  y: z.string(),
  d: z.string(),
})

const PrivateJwks = z.object({ keys: z.array(PrivateEcJwk).min(1) })

export type SigningKeys = z.infer<typeof PrivateJwks>

/**
 * Parses HUB_SIGNING_KEYS. The first key signs new tokens; the others stay in the JWKS
 * so tokens signed before a key rotation can still be checked.
 */
export function parseSigningKeys(text: string): SigningKeys {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('HUB_SIGNING_KEYS is not valid JSON')
  }
  const result = PrivateJwks.safeParse(json)
  if (!result.success) throw new Error('HUB_SIGNING_KEYS must be {"keys":[private ES256 JWK, ...]}')
  const kids = result.data.keys.map((k) => k.kid)
  if (new Set(kids).size !== kids.length) throw new Error('HUB_SIGNING_KEYS has duplicate kid values')
  return result.data
}

/** Parses COOKIE_KEYS: comma separated, each at least 32 characters. The first key signs new cookies. */
export function parseCookieKeys(text: string): string[] {
  const keys = text.split(',').map((k) => k.trim()).filter(Boolean)
  if (keys.length === 0 || keys.some((k) => k.length < 32)) {
    throw new Error('COOKIE_KEYS must be a comma separated list of keys with at least 32 characters each')
  }
  return keys
}

export async function generateSigningKey(): Promise<JWK> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = randomBytes(12).toString('base64url')
  return { ...(await exportJWK(privateKey)), kid, alg: 'ES256', use: 'sig' }
}

export const generateCookieKey = (): string => randomBytes(32).toString('base64url')
