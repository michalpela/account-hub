import { hkdfSync } from 'node:crypto'
import { EncryptJWT, jwtDecrypt } from 'jose'

/** Encrypts small values (the pending login) for a cookie, with a key derived from the cookie secret. */
export function sealer(secret: string, purpose: string) {
  const key = new Uint8Array(hkdfSync('sha256', secret, 'account-hub-auth-client', purpose, 32))
  return {
    seal: (payload: Record<string, unknown>, seconds: number) =>
      new EncryptJWT(payload).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setIssuedAt().setExpirationTime(`${String(seconds)}s`).encrypt(key),
    open: async (token: string): Promise<Record<string, unknown> | undefined> => {
      try {
        return (await jwtDecrypt(token, key, { keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'] })).payload
      } catch {
        return undefined
      }
    },
  }
}
