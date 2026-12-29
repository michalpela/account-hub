import { createHash } from 'node:crypto'
import type { Db } from '@account-hub/db'

const MAX_BYTES = 200 * 1024
const MIN_SIDE = 96
const MAX_SIDE = 1024
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

type Options = { fetch?: typeof fetch; timeoutMs?: number }

/** Downloads an icon and checks that it is a square PNG. The address comes from the app file and is on the app's own site. */
async function downloadIcon(url: string, { fetch: fetchImpl = fetch, timeoutMs = 10_000 }: Options): Promise<Buffer> {
  // no redirects: they could lead to another site
  const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'image/png' } })
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new Error(`the server answered with HTTP ${String(response.status)}`)
  }
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > MAX_BYTES) throw new Error(`the file is bigger than ${String(MAX_BYTES / 1024)} KB`)
    parts.push(part)
  }
  const png = Buffer.concat(parts)
  // the first part of every PNG (IHDR) has the width and height
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_START) || png.toString('latin1', 12, 16) !== 'IHDR') throw new Error('the file is not a PNG')
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  if (width !== height || width < MIN_SIDE || width > MAX_SIDE) {
    throw new Error(`the icon is ${String(width)}x${String(height)}; it must be a square of ${String(MIN_SIDE)}-${String(MAX_SIDE)} pixels`)
  }
  return png
}

/**
 * Saves a copy of the icon at this address, or removes the copy when there is no address.
 * If the download fails it throws, and the old copy stays.
 */
export async function saveIcon(db: Db, appId: string, url: string | undefined, options: Options = {}): Promise<void> {
  if (!url) {
    await db.deleteFrom('app_icons').where('app_id', '=', appId).execute()
    return
  }
  const png = await downloadIcon(url, options)
  const icon = { url, png, hash: createHash('sha256').update(png).digest('hex').slice(0, 32) }
  await db.insertInto('app_icons').values({ app_id: appId, ...icon }).onDuplicateKeyUpdate(icon).execute()
}
