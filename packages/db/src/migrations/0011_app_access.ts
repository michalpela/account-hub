import { sql, type Kysely } from 'kysely'

const TABLE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'

// Who may use an app: everyone, only administrators, or selected users (and administrators).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE users ADD COLUMN admin BOOLEAN NOT NULL DEFAULT FALSE AFTER picture_url`.execute(db)
  await sql`ALTER TABLE apps ADD COLUMN access ENUM('everyone', 'admins', 'selected') NOT NULL DEFAULT 'everyone' AFTER login`.execute(db)

  await sql.raw(`
    CREATE TABLE app_access (
      app_id     VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      user_id    BINARY(16)  NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (app_id, user_id),
      KEY app_access_user (user_id),
      CONSTRAINT app_access_app FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE,
      CONSTRAINT app_access_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ${TABLE}`).execute(db)

  // People who have not logged in yet. At the first login the invite becomes a row in app_access.
  // The address is compared byte by byte (utf8mb4_bin): similar letters must not match.
  await sql.raw(`
    CREATE TABLE app_invites (
      app_id     VARCHAR(40)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      email      VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
      created_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at DATETIME(3)  NOT NULL,
      PRIMARY KEY (app_id, email),
      KEY app_invites_email (email),
      KEY app_invites_expires (expires_at),
      CONSTRAINT app_invites_app FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE
    ) ${TABLE}`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS app_invites`.execute(db)
  await sql`DROP TABLE IF EXISTS app_access`.execute(db)
  await sql`ALTER TABLE apps DROP COLUMN access`.execute(db)
  await sql`ALTER TABLE users DROP COLUMN admin`.execute(db)
}
