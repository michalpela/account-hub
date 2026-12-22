import { randomBytes } from 'node:crypto'

/** UUID v7 (RFC 9562): grows with time, so it is a good InnoDB primary key. 16 bytes for BINARY(16). */
export function uuidv7(now = Date.now()): Buffer {
  const bytes = randomBytes(16)
  bytes.writeUIntBE(now, 0, 6)
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f)
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f)
  return bytes
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function uuidToString(bytes: Buffer): string {
  if (bytes.length !== 16) throw new Error('UUID must have 16 bytes')
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Rejects anything that is not a canonical UUID (lowercase, with dashes). */
export function uuidFromString(text: string): Buffer {
  if (!UUID.test(text)) throw new Error('Invalid UUID')
  return Buffer.from(text.replaceAll('-', ''), 'hex')
}
