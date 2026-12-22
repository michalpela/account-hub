import { exportJWK, generateKeyPair } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { createAuthClient, memoryStore, safeReturnTo } from '../src/index.ts'
import { sealer } from '../src/sealed.ts'

describe('safeReturnTo', () => {
  it('keeps local paths', () => {
    expect(safeReturnTo('/groups/5?tab=x#top')).toBe('/groups/5?tab=x#top')
    expect(safeReturnTo('/')).toBe('/')
  })

  for (const value of ['//evil.test', '/\\evil.test', 'https://evil.test', 'evil', '/a\\b', '/a\nb', '', 42, undefined, `/${'a'.repeat(1001)}`]) {
    it(`turns ${String(value).slice(0, 30)} into /`, () => {
      expect(safeReturnTo(value)).toBe('/')
    })
  }

  it('normalizes dot segments without leaving the site', () => {
    expect(safeReturnTo('/a/../../b')).toBe('/b')
  })
})

describe('sealed cookie values', () => {
  it('opens only with the same secret and purpose, and not after they expire', async () => {
    const a = sealer('a'.repeat(32), 'login')
    const token = await a.seal({ x: 1 }, 60)
    expect(await a.open(token)).toMatchObject({ x: 1 })
    expect(await sealer('b'.repeat(32), 'login').open(token)).toBeUndefined()
    expect(await sealer('a'.repeat(32), 'other').open(token)).toBeUndefined()
    expect(await a.open(`${token}x`)).toBeUndefined()
    expect(await a.open(await a.seal({ x: 1 }, -10))).toBeUndefined()
  })
})

describe('createAuthClient', () => {
  const base = {
    issuer: 'https://konto.test', clientId: 'slots', baseUrl: 'https://slots.test',
    cookieSecret: 'x'.repeat(32), sessions: memoryStore(), onLogin: () => Promise.resolve('u'), clientKey: '',
  }
  beforeAll(async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    base.clientKey = JSON.stringify({ ...(await exportJWK(privateKey)), kid: 'k1' })
  })

  it('refuses unsafe settings', () => {
    expect(() => createAuthClient({ ...base, baseUrl: 'http://slots.test' })).toThrow('https')
    expect(() => createAuthClient({ ...base, issuer: 'http://konto.test' })).toThrow('issuer must use https')
    expect(() => createAuthClient({ ...base, cookieSecret: 'short' })).toThrow('32')
    expect(() => createAuthClient({ ...base, clientKey: JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'a', y: 'b', kid: 'k1' }) })).toThrow('private JWK')
  })

  it('allows http for localhost', () => {
    expect(() => createAuthClient({ ...base, baseUrl: 'http://localhost:5173' })).not.toThrow()
    expect(() => createAuthClient({ ...base, issuer: 'http://localhost:3000' })).not.toThrow()
  })
})

describe('memory store', () => {
  it('remembers one-time keys until they expire', async () => {
    const s = memoryStore()
    expect(await s.useOnce('k', new Date(Date.now() + 60_000))).toBe(true)
    expect(await s.useOnce('k', new Date(Date.now() + 60_000))).toBe(false)
    expect(await s.useOnce('old', new Date(Date.now() - 1))).toBe(true)
    expect(await s.useOnce('old', new Date(Date.now() + 60_000))).toBe(true)
  })
})
