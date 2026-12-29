import { APP_ACCESS, appTextColumns, type App, type AppAccess, type Db } from '@account-hub/db'
import { exportJWK, generateKeyPair, type JWK } from 'jose'
import { z } from 'zod'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** An https URL (http only for local development), without user info, fragment or wildcards. */
const SafeUrl = z.string().max(500).superRefine((text, ctx) => {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    ctx.addIssue({ code: 'custom', message: 'not a valid URL' })
    return
  }
  const local = LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    ctx.addIssue({ code: 'custom', message: 'must use https (http only for localhost)' })
  }
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain a user name or password' })
  if (url.hash || text.includes('#')) ctx.addIssue({ code: 'custom', message: 'must not contain a fragment (#)' })
  if (text.includes('*')) ctx.addIssue({ code: 'custom', message: 'must not contain wildcards' })
  if (url.href !== text) ctx.addIssue({ code: 'custom', message: `must be written in its normal form: ${url.href}` })
})

/** Only public P-256 keys: a key with a private part ("d") must never be stored in the hub. */
const PublicEcJwk = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string().regex(/^[\w-]{43}$/),
  y: z.string().regex(/^[\w-]{43}$/),
  kid: z.string().regex(/^[A-Za-z0-9_.-]{4,64}$/),
  alg: z.literal('ES256').optional(),
  use: z.literal('sig').optional(),
}).strict()

const SCOPES = ['openid', 'profile', 'email'] as const

const PrivacyText = z.string().trim().min(20, 'is too short; say what the app stores and why').max(3000)

/** One text for every language, or a text for each language. */
const localized = (max: number) => {
  const text = z.string().trim().min(1).max(max)
  return z.union([text, z.object({ pl: text, en: text }).strict()],
    `must be a text or {"pl": "...", "en": "..."}, 1-${String(max)} characters each`)
}

/** Fields of every app file. */
const common = {
  id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, 'lower case letters, digits and "-", starting with a letter, 2-40 characters'),
  name: localized(100),
  description: localized(300).optional(),
  /** What the app stores and why, in Polish and English. Shown in the privacy policy. */
  privacy: z.object({ pl: PrivacyText, en: PrivacyText }).strict().optional(),
  url: SafeUrl,
  /** A square PNG on the app's own site; the hub keeps a copy for the home page. */
  icon: SafeUrl.optional(),
  listed: z.boolean().default(true),
  disabled: z.boolean().default(false),
}

const hasPrivacy = (spec: { listed: boolean; privacy?: unknown }) => !spec.listed || spec.privacy !== undefined
const PRIVACY_MISSING = {
  path: ['privacy'], error: 'is required for a listed app: {"pl": "...", "en": "..."} saying what the app stores and why',
}

const iconOnOwnSite = (spec: { url: string; icon?: string | undefined }) =>
  !spec.icon || (URL.canParse(spec.url) && URL.canParse(spec.icon) && new URL(spec.icon).origin === new URL(spec.url).origin)
const ICON_ELSEWHERE = { path: ['icon'], error: 'must be on the same site as "url"' }

/** An app that logs its users in with the hub (an OIDC client). */
const LoginAppSpec = z.object({
  ...common,
  login: z.literal(true, 'must be true or false').default(true),
  /** Only a starting value: left out in an update, the choice made in the admin panel stays. */
  access: z.enum(APP_ACCESS).optional(),
  redirect_uris: z.array(SafeUrl).min(1).max(10),
  post_logout_redirect_uris: z.array(SafeUrl).max(10).default([]),
  jwks: z.object({ keys: z.array(z.unknown()).min(1).max(5) }).strict().transform((jwks, ctx) => {
    const keys: z.infer<typeof PublicEcJwk>[] = []
    for (const [i, key] of jwks.keys.entries()) {
      if (typeof key === 'object' && key !== null && 'd' in key) {
        ctx.addIssue({ code: 'custom', path: ['keys', i], message: 'is a PRIVATE key; give only the public key' })
        return z.NEVER
      }
      const parsed = PublicEcJwk.safeParse(key)
      if (!parsed.success) {
        ctx.addIssue({ code: 'custom', path: ['keys', i], message: 'must be a public EC P-256 (ES256) key with a kid' })
        return z.NEVER
      }
      keys.push({ ...parsed.data, alg: 'ES256', use: 'sig' })
    }
    if (new Set(keys.map((k) => k.kid)).size !== keys.length) {
      ctx.addIssue({ code: 'custom', path: ['keys'], message: 'has duplicate kid values' })
      return z.NEVER
    }
    return { keys }
  }),
  scopes: z.array(z.enum(SCOPES)).refine((s) => s.includes('openid'), 'must include openid')
    .refine((s) => new Set(s).size === s.length, 'has duplicates').default(['openid', 'profile', 'email']),
  delete_url: SafeUrl.optional(),
}).strict().refine(hasPrivacy, PRIVACY_MISSING).refine(iconOnOwnSite, ICON_ELSEWHERE)

const NotWithoutLogin = z.never('is not allowed with "login": false').optional()

/** An app that works without an account: the hub only lists it, so nothing about the login may be set. */
const NoLoginAppSpec = z.object({
  ...common,
  login: z.literal(false),
  access: NotWithoutLogin,
  redirect_uris: NotWithoutLogin,
  post_logout_redirect_uris: NotWithoutLogin,
  jwks: NotWithoutLogin,
  scopes: NotWithoutLogin,
  delete_url: NotWithoutLogin,
}).strict().refine(hasPrivacy, PRIVACY_MISSING).refine(iconOnOwnSite, ICON_ELSEWHERE)

export type AppSpec = z.output<typeof LoginAppSpec> | z.output<typeof NoLoginAppSpec>

/** Reads and checks an app file. Throws an error that lists every problem. */
export function parseAppSpec(text: string): AppSpec {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('The app file is not valid JSON')
  }
  const withoutLogin = typeof json === 'object' && json !== null && 'login' in json && json.login === false
  const result = (withoutLogin ? NoLoginAppSpec : LoginAppSpec).safeParse(json)
  if (!result.success) {
    const lines = result.error.issues.map((i) => `- ${i.path.join('.') || '(file)'}: ${i.message}`)
    throw new Error(`The app file has problems:\n${lines.join('\n')}`)
  }
  return result.data
}

/** What the administrator panel can change too. */
const panelColumns = (spec: AppSpec) => ({
  ...appTextColumns({ name: spec.name, description: spec.description }), listed: spec.listed,
})

function row(spec: AppSpec) {
  return {
    privacy: spec.privacy ? JSON.stringify(spec.privacy) : null,
    url: spec.url,
    login: spec.login,
    ...(spec.access ? { access: spec.access } : {}),
    // an app without login has no addresses, keys or scopes
    redirect_uris: JSON.stringify(spec.redirect_uris ?? []),
    post_logout_redirect_uris: JSON.stringify(spec.post_logout_redirect_uris ?? []),
    jwks: JSON.stringify(spec.jwks ?? { keys: [] }),
    scopes: (spec.scopes ?? []).join(' '),
    delete_url: spec.delete_url ?? null,
  }
}

/**
 * Adds an app, or with `update` replaces the settings of an existing one. Returns what happened.
 * An update keeps the name, description and `listed`, which may have been changed in the administrator panel;
 * with `texts` it takes them from the file too.
 */
export async function saveApp(db: Db, spec: AppSpec, { update = false, texts = false } = {}): Promise<'added' | 'updated'> {
  return db.transaction().execute(async (trx) => {
    // the lock keeps new users of the app out until the change is saved
    const existing = await trx.selectFrom('apps').select(['id', 'login', 'access', 'listed', 'disabled_at']).where('id', '=', spec.id).forUpdate().executeTakeFirst()
    if (existing && !update) throw new Error(`App "${spec.id}" already exists; use --update to change it`)
    if (!existing && update) throw new Error(`App "${spec.id}" does not exist; leave out --update to add it`)
    if (existing?.login && !spec.login && await hasUsers(trx, spec.id)) {
      throw new Error(`App "${spec.id}" already has users, so "login" cannot be changed to false`)
    }
    // the hub cannot protect an app without login, so it must not become one while its access is limited
    if (existing && !spec.login && existing.access !== 'everyone') {
      throw new Error(`App "${spec.id}" has limited access, so "login" cannot be changed to false`)
    }
    const disabledAt = spec.disabled ? (existing?.disabled_at ?? new Date()) : null
    if (existing) {
      // the file may say "listed": false while the panel shows the app on the home page
      if (!texts && existing.listed && !spec.privacy) {
        throw new Error(`App "${spec.id}" is shown on the home page, so "privacy" is required`)
      }
      await trx.updateTable('apps').set({ ...row(spec), ...(texts ? panelColumns(spec) : {}), disabled_at: disabledAt }).where('id', '=', spec.id).execute()
      return 'updated'
    }
    await trx.insertInto('apps').values({ id: spec.id, ...row(spec), ...panelColumns(spec), disabled_at: disabledAt }).execute()
    return 'added'
  })
}

/** Members, and also users who only logged in: the app may keep data of both. */
async function hasUsers(db: Db, appId: string): Promise<boolean> {
  const member = await db.selectFrom('user_apps').select('app_id').where('app_id', '=', appId).limit(1).executeTakeFirst()
  const login = await db.selectFrom('app_logins').select('app_id').where('app_id', '=', appId).limit(1).executeTakeFirst()
  return member !== undefined || login !== undefined
}

export type AppSummary = { id: string; name: string; url: string; login: boolean; access: AppAccess; users: number; keys: string[]; disabled: boolean }

export async function listApps(db: Db): Promise<AppSummary[]> {
  const apps: App[] = await db.selectFrom('apps').selectAll().orderBy('id').execute()
  const counts = await db.selectFrom('user_apps').select(['app_id', db.fn.countAll<number | string>().as('users')]).groupBy('app_id').execute()
  const users = new Map(counts.map((c) => [c.app_id, Number(c.users)]))
  return apps.map((app) => ({
    id: app.id,
    name: app.name,
    url: app.url,
    login: app.login !== 0,
    access: app.access,
    users: users.get(app.id) ?? 0,
    keys: (JSON.parse(app.jwks) as { keys: { kid: string }[] }).keys.map((k) => k.kid),
    disabled: app.disabled_at !== null,
  }))
}

/** A new key pair for a project: the private key goes to the project, the public one to the app file. */
export async function generateAppKey(appId: string, now = new Date()): Promise<{ privateJwk: JWK; publicJwk: JWK }> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = `${appId}-${now.toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`
  const meta = { kid, alg: 'ES256', use: 'sig' }
  return { privateJwk: { ...(await exportJWK(privateKey)), ...meta }, publicJwk: { ...(await exportJWK(publicKey)), ...meta } }
}
