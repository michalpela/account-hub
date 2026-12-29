import { sql, type Kysely } from 'kysely'

// A copy of the icon of each app for the home page. A separate table: queries on apps do not load the pictures,
// and a new icon does not change apps.updated_at, which is the date of the privacy policy.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(`
    CREATE TABLE app_icons (
      app_id     VARCHAR(40)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      url        VARCHAR(500) NOT NULL,
      hash       CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      png        MEDIUMBLOB   NOT NULL,
      updated_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      KEY app_icons_hash (hash),
      CONSTRAINT app_icons_app FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS app_icons`.execute(db)
}
