import { sql, type Kysely } from 'kysely'

// IDs and keys use ascii_bin: byte-by-byte comparison, case-sensitive, no surprises.
const TABLE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(`
    CREATE TABLE users (
      id            BINARY(16)   NOT NULL PRIMARY KEY,
      google_sub    VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      email         VARCHAR(254) NOT NULL,
      name          VARCHAR(100) NOT NULL,
      locale        VARCHAR(10)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      picture_url   VARCHAR(1000) NULL,
      created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      last_login_at DATETIME(3)  NULL,
      disabled_at   DATETIME(3)  NULL,
      UNIQUE KEY users_google_sub (google_sub),
      -- BCP 47 tag such as 'pl' or 'en-GB'; the app decides which ones it supports
      CONSTRAINT users_locale_format CHECK (locale REGEXP '^[a-z]{2}(-[A-Z]{2})?$')
    ) ${TABLE}`).execute(db)

  await sql.raw(`
    CREATE TABLE apps (
      id            VARCHAR(40)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      name          VARCHAR(100) NOT NULL,
      description   VARCHAR(300) NULL,
      url           VARCHAR(500) NOT NULL,
      redirect_uris JSON         NOT NULL,
      post_logout_redirect_uris JSON NOT NULL DEFAULT '[]',
      jwks          JSON         NOT NULL,
      scopes        VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'openid profile',
      delete_url    VARCHAR(500) NULL,
      listed        BOOLEAN      NOT NULL DEFAULT TRUE,
      created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      disabled_at   DATETIME(3)  NULL,
      CONSTRAINT apps_id_format CHECK (id REGEXP '^[a-z][a-z0-9-]{1,39}$'),
      CONSTRAINT apps_redirect_uris_array CHECK (JSON_VALID(redirect_uris) AND JSON_TYPE(redirect_uris) = 'ARRAY'),
      CONSTRAINT apps_post_logout_array CHECK (JSON_VALID(post_logout_redirect_uris) AND JSON_TYPE(post_logout_redirect_uris) = 'ARRAY'),
      CONSTRAINT apps_jwks_object CHECK (JSON_VALID(jwks) AND JSON_TYPE(jwks) = 'OBJECT')
    ) ${TABLE}`).execute(db)

  await sql.raw(`
    CREATE TABLE user_apps (
      user_id    BINARY(16)  NOT NULL,
      app_id     VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (user_id, app_id),
      KEY user_apps_app (app_id),
      CONSTRAINT user_apps_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT user_apps_app FOREIGN KEY (app_id) REFERENCES apps (id)
    ) ${TABLE}`).execute(db)

  // oidc-provider data (sessions, codes, interactions, grants). The IDs are bearer secrets
  // (e.g. a code or a session cookie value), so the database stores only their SHA-256.
  await sql.raw(`
    CREATE TABLE oidc_store (
      model         VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      id_hash       BINARY(32)  NOT NULL,
      payload       JSON        NOT NULL,
      grant_id_hash BINARY(32)  NULL,
      uid_hash      BINARY(32)  NULL,
      expires_at    DATETIME(3) NULL,
      consumed_at   DATETIME(3) NULL,
      PRIMARY KEY (model, id_hash),
      KEY oidc_store_grant (grant_id_hash),
      KEY oidc_store_uid (model, uid_hash),
      KEY oidc_store_expires (expires_at),
      CONSTRAINT oidc_store_payload_object CHECK (JSON_VALID(payload) AND JSON_TYPE(payload) = 'OBJECT')
    ) ${TABLE}`).execute(db)

  // Rate limits live in the database because the hosting may stop and restart the process.
  await sql.raw(`
    CREATE TABLE rate_limits (
      bucket   VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      hits     INT UNSIGNED NOT NULL,
      reset_at DATETIME(3)  NOT NULL,
      KEY rate_limits_reset (reset_at)
    ) ${TABLE}`).execute(db)

  // No foreign key to users: the user row is deleted only after every app confirms the deletion.
  await sql.raw(`
    CREATE TABLE deletion_jobs (
      id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id         BINARY(16)  NOT NULL,
      app_id          VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      status          ENUM('pending', 'done', 'failed') NOT NULL DEFAULT 'pending',
      attempts        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
      next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_error      VARCHAR(500) NULL,
      created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY deletion_jobs_user_app (user_id, app_id),
      KEY deletion_jobs_due (status, next_attempt_at),
      CONSTRAINT deletion_jobs_app FOREIGN KEY (app_id) REFERENCES apps (id)
    ) ${TABLE}`).execute(db)

  // No foreign keys: entries outlive a deleted account until the retention cleanup removes them.
  await sql.raw(`
    CREATE TABLE audit_log (
      id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      event      VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      user_id    BINARY(16)  NULL,
      app_id     VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ip         VARCHAR(45) CHARACTER SET ascii COLLATE ascii_bin NULL,
      details    JSON        NULL,
      KEY audit_log_created (created_at),
      KEY audit_log_user (user_id),
      CONSTRAINT audit_log_details_object CHECK (details IS NULL OR (JSON_VALID(details) AND JSON_TYPE(details) = 'OBJECT'))
    ) ${TABLE}`).execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['audit_log', 'deletion_jobs', 'rate_limits', 'oidc_store', 'user_apps', 'apps', 'users']) {
    await sql.raw(`DROP TABLE IF EXISTS ${table}`).execute(db)
  }
}
