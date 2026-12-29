import type { Db } from '@account-hub/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseAppSpec, saveApp } from '../src/apps.ts'
import { saveIcon } from '../src/icons.ts'
import { freshDb, pngOf } from './helpers.ts'

const ICON = 'https://pdf.test/icon.png'
const spec = (over: Record<string, unknown> = {}) => parseAppSpec(JSON.stringify({
  id: 'pdf', name: 'PDF', url: 'https://pdf.test/', login: false, listed: false, ...over,
}))
const answer = (body: Buffer | null, status = 200): typeof fetch =>
  () => Promise.resolve(new Response(body ? new Uint8Array(body) : null, { status, ...(status === 302 ? { headers: { location: 'https://evil.test/' } } : {}) }))

let db: Db
beforeAll(async () => { db = await freshDb() })
afterAll(async () => { await db.destroy() })
beforeEach(async () => {
  await db.deleteFrom('apps').execute()
  await saveApp(db, spec())
})
const saved = () => db.selectFrom('app_icons').select(['url', 'hash', 'png']).executeTakeFirst()

describe('app icon', () => {
  it('must be on the site of the app', () => {
    expect(spec({ icon: ICON }).icon).toBe(ICON)
    for (const icon of ['https://evil.test/icon.png', 'http://pdf.test/icon.png', 'https://pdf.test:8443/icon.png', 'icon.png']) {
      expect(() => spec({ icon }), icon).toThrow('- icon')
    }
  })

  it('is saved, replaced and removed without changing the app row', async () => {
    const before = await db.selectFrom('apps').select('updated_at').executeTakeFirstOrThrow()
    await saveIcon(db, 'pdf', ICON, { fetch: answer(pngOf(192)) })
    const first = await saved()
    expect(first).toMatchObject({ url: ICON, png: pngOf(192) })
    expect(first?.hash).toMatch(/^[0-9a-f]{32}$/)
    await saveIcon(db, 'pdf', ICON, { fetch: answer(pngOf(512)) })
    expect((await saved())?.png).toEqual(pngOf(512))
    expect((await saved())?.hash).not.toBe(first?.hash)
    await saveIcon(db, 'pdf', undefined)
    expect(await saved()).toBeUndefined()
    expect(await db.selectFrom('apps').select('updated_at').executeTakeFirstOrThrow()).toEqual(before)
  })

  it('keeps the old copy when the new file is wrong or the site does not answer', async () => {
    await saveIcon(db, 'pdf', ICON, { fetch: answer(pngOf(192)) })
    const bad: [typeof fetch, string][] = [
      [answer(null, 404), 'HTTP 404'],
      [answer(null, 302), 'HTTP 302'],
      [answer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')), 'not a PNG'],
      [answer(Buffer.alloc(0)), 'not a PNG'],
      [answer(pngOf(192, 100)), '192x100'],
      [answer(pngOf(32)), '32x32'],
      [answer(Buffer.concat([pngOf(192), Buffer.alloc(200 * 1024)])), 'bigger than 200 KB'],
      [() => Promise.reject(new Error('no connection')), 'no connection'],
    ]
    for (const [fetch, message] of bad) await expect(saveIcon(db, 'pdf', ICON, { fetch })).rejects.toThrow(message)
    expect((await saved())?.png).toEqual(pngOf(192))
  })

  it('goes away with the app', async () => {
    await saveIcon(db, 'pdf', ICON, { fetch: answer(pngOf(192)) })
    await db.deleteFrom('apps').execute()
    expect(await saved()).toBeUndefined()
  })
})
