import { afterAll, describe, expect, it } from 'vitest'
import { dbConfigFromEnv } from '../src/index.js'
import { createTestPool } from './helpers.js'

describe('dbConfigFromEnv', () => {
  const base = { DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'n' }

  it('czyta ustawienia z domyślnym hostem i portem', () => {
    expect(dbConfigFromEnv(base)).toEqual({ host: 'localhost', port: 3306, user: 'u', password: 'p', database: 'n' })
  })

  it('odrzuca brak hasła', () => {
    expect(() => dbConfigFromEnv({ ...base, DB_PASSWORD: '' })).toThrow('DB_PASSWORD')
  })

  it('odrzuca zły port', () => {
    expect(() => dbConfigFromEnv({ ...base, DB_PORT: 'abc' })).toThrow('DB_PORT')
  })
})

describe('baza testowa', () => {
  const pool = createTestPool()
  afterAll(() => pool.end())

  it('łączy się z MariaDB 10.11 w UTF-8', async () => {
    const [rows] = await pool.query('SELECT VERSION() AS version, @@character_set_server AS charset')
    const [row] = rows as { version: string; charset: string }[]
    expect(row?.version).toMatch(/^10\.11\./)
    expect(row?.charset).toBe('utf8mb4')
  })

  it('nie pozwala na wiele poleceń w jednym zapytaniu', async () => {
    await expect(pool.query('SELECT 1; SELECT 2')).rejects.toThrow()
  })
})
