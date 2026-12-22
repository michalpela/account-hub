import { createPool, dbConfigFromEnv } from '../src/index.js'

export function testDbConfig() {
  const config = dbConfigFromEnv({
    TEST_DB_HOST: '127.0.0.1',
    TEST_DB_PORT: '3307',
    TEST_DB_USER: 'hub',
    TEST_DB_PASSWORD: 'hub-local-only',
    TEST_DB_NAME: 'account_hub_test',
    ...process.env,
  }, 'TEST_')
  if (!config.database.endsWith('_test')) {
    throw new Error('Testy kasują dane: nazwa bazy testowej musi kończyć się na _test')
  }
  return config
}

export const createTestPool = () => createPool(testDbConfig())
