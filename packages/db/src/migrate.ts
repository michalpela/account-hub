import { Migrator, type MigrationResultSet } from 'kysely/migration'
import type { Db } from './db.ts'
import { migrationProvider } from './migrations/index.ts'

export function createMigrator(db: Db): Migrator {
  return new Migrator({ db, provider: migrationProvider })
}

function unwrap({ error, results }: MigrationResultSet): string[] {
  const failed = results?.find((r) => r.status === 'Error')
  if (error !== undefined || failed) {
    const reason = error instanceof Error ? error.message : 'unknown error'
    throw new Error(`Migration ${failed?.migrationName ?? ''} failed: ${reason}`)
  }
  return (results ?? []).map((r) => `${r.direction === 'Up' ? '+' : '-'} ${r.migrationName}`)
}

export async function migrateToLatest(db: Db): Promise<string[]> {
  return unwrap(await createMigrator(db).migrateToLatest())
}

export async function migrateDown(db: Db): Promise<string[]> {
  return unwrap(await createMigrator(db).migrateDown())
}
