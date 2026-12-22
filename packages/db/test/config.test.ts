import { describe, expect, it } from 'vitest'
import { dbConfigFromEnv } from '../src/index.ts'

describe('dbConfigFromEnv', () => {
  const base = { DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'n' }

  it('reads settings with the default host and port', () => {
    expect(dbConfigFromEnv(base)).toEqual({ host: 'localhost', port: 3306, user: 'u', password: 'p', database: 'n' })
  })

  it('reads settings with a prefix', () => {
    expect(dbConfigFromEnv({ TEST_DB_USER: 'a', TEST_DB_PASSWORD: 'b', TEST_DB_NAME: 'c_test' }, 'TEST_').database).toBe('c_test')
  })

  it('rejects a missing password', () => {
    expect(() => dbConfigFromEnv({ ...base, DB_PASSWORD: '' })).toThrow('DB_PASSWORD')
  })

  it('rejects an invalid port', () => {
    expect(() => dbConfigFromEnv({ ...base, DB_PORT: 'abc' })).toThrow('DB_PORT')
  })
})
