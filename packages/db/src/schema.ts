import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely'

// These types match the migrations in ./migrations. JSON columns come back as text (jsonStrings in db.ts),
// so they are strings here; the code that uses them parses and validates them.
type CreatedAt = ColumnType<Date, Date | undefined, never>
type UpdatedAt = ColumnType<Date, Date | undefined, Date | undefined>
type Json = string

/** Who may use an app; 'selected' and 'admins' both include the administrators. */
export type AppAccess = 'everyone' | 'admins' | 'selected'

export interface UsersTable {
  id: Buffer
  google_sub: string
  email: string
  name: string
  /** First name from Google; empty until the next login for older accounts. */
  given_name: ColumnType<string | null, string | null | undefined, string | null>
  locale: string
  picture_url: string | null
  /** 1 for administrators of the home page panel; set only with `app admin add`. */
  admin: ColumnType<number, boolean | undefined, boolean>
  created_at: CreatedAt
  updated_at: UpdatedAt
  last_login_at: Date | null
  disabled_at: Date | null
  /** Set when the user asked to delete the account; the row goes when every project confirmed. */
  deletion_requested_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

export interface AppsTable {
  id: string
  name: string
  description: string | null
  /** JSON: the name and description per language, e.g. {"name": {"pl": "...", "en": "..."}}; read it with localizeApps */
  translations: ColumnType<Json | null, Json | null | undefined, Json | null>
  /** JSON: what the app stores, one text per language, e.g. {"pl": "...", "en": "..."} */
  privacy: ColumnType<Json | null, Json | null | undefined, Json | null>
  url: string
  /** 0 for an app without login: only shown on the home page, never an OIDC client. */
  login: ColumnType<number, boolean | undefined, boolean>
  access: ColumnType<AppAccess, AppAccess | undefined, AppAccess>
  redirect_uris: Json
  post_logout_redirect_uris: ColumnType<Json, Json | undefined, Json>
  jwks: Json
  scopes: ColumnType<string, string | undefined, string>
  delete_url: string | null
  listed: ColumnType<number, boolean | undefined, boolean>
  created_at: CreatedAt
  updated_at: UpdatedAt
  disabled_at: Date | null
}

export interface UserAppsTable {
  user_id: Buffer
  app_id: string
  created_at: CreatedAt
}

/** Users with access to an app whose access is 'selected'. */
export interface AppAccessTable {
  app_id: string
  user_id: Buffer
  created_at: CreatedAt
}

export interface AppInvitesTable {
  app_id: string
  /** Lower case. */
  email: string
  created_at: CreatedAt
  expires_at: Date
}

/** A copy of the icon of an app, shown on the home page. */
export interface AppIconsTable {
  app_id: string
  /** Where the copy was downloaded from. */
  url: string
  /** Of the picture; part of its address on the home page, so browsers can keep it for good. */
  hash: string
  png: Buffer
  updated_at: UpdatedAt
}

export interface OidcStoreTable {
  model: string
  id_hash: Buffer
  payload: Json
  grant_id_hash: Buffer | null
  uid_hash: Buffer | null
  expires_at: Date | null
  consumed_at: Date | null
}

export interface RateLimitsTable {
  bucket: string
  hits: number
  reset_at: Date
}

export interface DeletionJobsTable {
  id: Generated<string>
  user_id: Buffer
  app_id: string
  status: ColumnType<'pending' | 'done' | 'failed', 'pending' | 'done' | 'failed' | undefined>
  attempts: ColumnType<number, number | undefined, number>
  next_attempt_at: ColumnType<Date, Date | undefined, Date>
  last_error: string | null
  created_at: CreatedAt
  updated_at: UpdatedAt
}

export interface AuditLogTable {
  id: Generated<string>
  created_at: CreatedAt
  event: string
  user_id: Buffer | null
  app_id: string | null
  ip: string | null
  details: Json | null
}

export interface GoogleLoginsTable {
  state_hash: Buffer
  interaction_uid: string
  code_verifier: string
  nonce: string
  expires_at: Date
}

export interface AppLoginsTable {
  user_id: Buffer
  app_id: string
  first_login_at: CreatedAt
  last_login_at: ColumnType<Date, Date | undefined, Date>
}

export interface ApiReplayTable {
  jti_hash: Buffer
  expires_at: Date
}

/** Tables of @account-hub/auth-client, used by the home page. */
export interface HubSessionsTable {
  id_hash: string
  user_id: string
  sub: string
  auth_time: Date
  created_at: Date
  expires_at: Date
  idle_expires_at: Date
  id_token: ColumnType<string | null, string | null | undefined, string | null>
}

export interface HubOnceTable {
  key_hash: string
  expires_at: Date
}

export interface Database {
  users: UsersTable
  apps: AppsTable
  user_apps: UserAppsTable
  app_access: AppAccessTable
  app_invites: AppInvitesTable
  app_icons: AppIconsTable
  oidc_store: OidcStoreTable
  rate_limits: RateLimitsTable
  deletion_jobs: DeletionJobsTable
  audit_log: AuditLogTable
  google_logins: GoogleLoginsTable
  app_logins: AppLoginsTable
  api_replay: ApiReplayTable
  hub_sessions: HubSessionsTable
  hub_once: HubOnceTable
}

export type User = Selectable<UsersTable>
export type NewUser = Insertable<UsersTable>
export type UserUpdate = Updateable<UsersTable>
export type App = Selectable<AppsTable>
export type NewApp = Insertable<AppsTable>
