import { sql, type Kysely } from 'kysely'

const TABLE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'

export async function up(db: Kysely<unknown>): Promise<void> {
  // Which user logged in to which project. A project may add as a member only a user who logged in to it.
  await sql.raw(`
    CREATE TABLE app_logins (
      user_id        BINARY(16)  NOT NULL,
      app_id         VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      first_login_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_login_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (user_id, app_id),
      KEY app_logins_app (app_id),
      CONSTRAINT app_logins_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT app_logins_app FOREIGN KEY (app_id) REFERENCES apps (id) ON DELETE CASCADE
    ) ${TABLE}`).execute(db)

  // jti of tokens that projects send to the hub API, kept until the token expires (no replays).
  await sql.raw(`
    CREATE TABLE api_replay (
      jti_hash   BINARY(32)  NOT NULL PRIMARY KEY,
      expires_at DATETIME(3) NOT NULL,
      KEY api_replay_expires (expires_at)
    ) ${TABLE}`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS api_replay`.execute(db)
  await sql`DROP TABLE IF EXISTS app_logins`.execute(db)
}
