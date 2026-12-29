import type { Migration, MigrationProvider } from 'kysely/migration'
import * as m0001 from './0001_initial.ts'
import * as m0002 from './0002_google_logins.ts'
import * as m0003 from './0003_members_api.ts'
import * as m0004 from './0004_home_sessions.ts'
import * as m0005 from './0005_account_deletion.ts'
import * as m0006 from './0006_app_privacy.ts'
import * as m0007 from './0007_session_id_token.ts'
import * as m0008 from './0008_user_given_name.ts'
import * as m0009 from './0009_app_login.ts'
import * as m0010 from './0010_app_translations.ts'
import * as m0011 from './0011_app_access.ts'
import * as m0012 from './0012_app_icons.ts'

// A static list instead of reading a folder: after the esbuild bundle the migration files are not on disk.
const migrations: Record<string, Migration> = {
  '0001_initial': m0001,
  '0002_google_logins': m0002,
  '0003_members_api': m0003,
  '0004_home_sessions': m0004,
  '0005_account_deletion': m0005,
  '0006_app_privacy': m0006,
  '0007_session_id_token': m0007,
  '0008_user_given_name': m0008,
  '0009_app_login': m0009,
  '0010_app_translations': m0010,
  '0011_app_access': m0011,
  '0012_app_icons': m0012,
}

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(migrations),
}
