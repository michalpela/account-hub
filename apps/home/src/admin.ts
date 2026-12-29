import type { AuthClient } from '@account-hub/auth-client'
import {
  APP_ACCESS, appTextColumns, deleteOidcDataOf, grantAccess, inviteToApp, localizeApps, normalizeEmail, uuidFromString, uuidToString,
  type AppAccess, type Db,
} from '@account-hub/db'
import { LOCALES, type Locale } from '@account-hub/i18n'
import { checkCsrfToken, csrfToken, sameOriginPost } from '@account-hub/web'
import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { sql } from 'kysely'
import {
  APP_TEXT_MAX, renderAdminApp, renderAdminApps, renderAdminUsers, type AdminNotice, type AppTexts,
} from './admin-pages.ts'
import type { HomeConfig } from './config.ts'
import type { Viewer } from './pages.ts'

/** The panel needs a login at most this many seconds old, so a forgotten open browser is not enough. */
export const ADMIN_LOGIN_SECONDS = 30 * 60

const MAX_USERS = 100
const MAX_CHOICES = 500
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type SignedIn = Viewer & { id: Buffer; sub: string }
type Deps = {
  config: HomeConfig; db: Db; auth: AuthClient
  viewerOf: (req: Request) => Promise<SignedIn | undefined>
}

const NOTICES: readonly AdminNotice[] = ['saved', 'granted', 'invited', 'badEmail', 'notFound', 'refused', 'noPrivacy']

/**
 * The administrator panel: the name and description of the apps, who may use them, and blocking users. App and
 * login addresses, keys and the administrator role are left to the command line on purpose, so a stolen session
 * cannot change them.
 */
export function adminRoutes({ config, db, auth, viewerOf }: Deps): Router {
  const r = express.Router()
  const keys = [config.cookieSecret]
  const admins = new WeakMap<Request, SignedIn>()
  const adminOf = (req: Request): SignedIn => {
    const admin = admins.get(req)
    if (!admin) throw new Error('admin route without the admin check')
    return admin
  }

  // for every address under /admin, also ones that do not exist: others are sent to the home page
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    const current = auth.user(req)
    if (!current && req.method === 'GET') {
      await auth.startLogin(res, { returnTo: req.originalUrl })
      return
    }
    const viewer = await viewerOf(req)
    if (!current || !viewer?.admin) {
      res.redirect(303, '/')
      return
    }
    if (Date.now() - current.authTime.getTime() > ADMIN_LOGIN_SECONDS * 1000) {
      if (req.method === 'GET') await auth.startLogin(res, { returnTo: req.originalUrl, maxAge: ADMIN_LOGIN_SECONDS, locale: viewer.locale })
      else res.redirect(303, '/admin')
      return
    }
    admins.set(req, viewer)
    next()
  })

  const csrf = (admin: SignedIn) => csrfToken(keys, 'admin', admin.sub)
  const noticeOf = (req: Request) => NOTICES.find((n) => n === req.query['notice'])

  type Entry = { event: string; userId?: Buffer; appId?: string; details?: Record<string, string> }
  /** Every change is written to the audit log in the same transaction, with the administrator who made it. */
  const audit = (trx: Db, req: Request, { event, userId, appId, details }: Entry) => trx.insertInto('audit_log').values({
    event, user_id: userId ?? null, app_id: appId ?? null, ip: req.ip?.slice(0, 45) ?? null,
    details: JSON.stringify({ by: adminOf(req).sub, ...details }),
  }).execute()

  /** Any app except the home page itself. */
  const findApp = (id: unknown) => db.selectFrom('apps')
    .select(['id', 'name', 'description', 'translations', 'privacy', 'login', 'access', 'listed', 'disabled_at'])
    .where('id', '=', String(id)).where('id', '!=', config.clientId).executeTakeFirst()
  type AppRow = NonNullable<Awaited<ReturnType<typeof findApp>>>

  const textsOf = (app: AppRow): AppTexts => {
    const inLocale = (locale: Locale) => localizeApps([app], locale)[0] ?? app
    const each = (text: (a: AppRow) => string) => ({ pl: text(inLocale('pl')), en: text(inLocale('en')) })
    return { name: each((a) => a.name), description: each((a) => a.description ?? ''), listed: app.listed !== 0 }
  }

  const activeUser = async (id: string | undefined) => (id && UUID.test(id)
    ? db.selectFrom('users').select(['id', 'admin']).where('id', '=', uuidFromString(id)).where('disabled_at', 'is', null).executeTakeFirst()
    : undefined)

  r.get('/', (_req, res) => { res.redirect(303, '/admin/apps') })

  r.get('/apps', async (req, res) => {
    const admin = adminOf(req)
    const rows = await db.selectFrom('apps').select(['id', 'name', 'translations', 'url', 'login', 'access', 'listed', 'disabled_at'])
      .where('id', '!=', config.clientId).execute()
    const apps = localizeApps(rows, admin.locale)
      .map((a) => ({ id: a.id, name: a.name, login: a.login !== 0, access: a.access, listed: a.listed !== 0, disabled: a.disabled_at !== null }))
    res.type('html').send(renderAdminApps(admin.locale, admin, apps))
  })

  /** The page of one app; `texts` are values that could not be saved, so the administrator can correct them. */
  const appPage = async (req: Request, app: AppRow, notice: AdminNotice | undefined, texts = textsOf(app)) => {
    const admin = adminOf(req)
    const users = await db.selectFrom('app_access').innerJoin('users', 'users.id', 'app_access.user_id')
      .select(['users.id', 'users.name', 'users.email', 'users.disabled_at']).where('app_access.app_id', '=', app.id).orderBy('users.name').execute()
    const invites = await db.selectFrom('app_invites').select(['email', 'expires_at'])
      .where('app_id', '=', app.id).where('expires_at', '>', new Date()).orderBy('email').execute()
    const others = await db.selectFrom('users').select(['id', 'name', 'email'])
      .where('disabled_at', 'is', null).where('admin', '=', 0)
      .where('id', 'not in', db.selectFrom('app_access').select('user_id').where('app_id', '=', app.id))
      .orderBy('name').limit(MAX_CHOICES).execute()
    return renderAdminApp(admin.locale, admin, {
      id: app.id, name: localizeApps([app], admin.locale)[0]?.name ?? app.name, login: app.login !== 0, texts,
      access: app.access, listed: app.listed !== 0, disabled: app.disabled_at !== null,
      users: users.map((u) => ({ id: uuidToString(u.id), name: u.name, email: u.email, blocked: u.disabled_at !== null })),
      invites: invites.map((i) => ({ email: i.email, expires: i.expires_at })),
      others: others.map((u) => ({ id: uuidToString(u.id), name: u.name, email: u.email })),
    }, csrf(admin), notice)
  }

  r.get('/apps/:id', async (req, res) => {
    const app = await findApp(req.params.id)
    if (app) res.type('html').send(await appPage(req, app, noticeOf(req)))
    else res.redirect(303, '/admin/apps')
  })

  r.get('/users', async (req, res) => {
    const admin = adminOf(req)
    const search = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 100) : ''
    let query = db.selectFrom('users').select(['id', 'name', 'email', 'admin', 'last_login_at', 'disabled_at', 'deletion_requested_at'])
      .orderBy('last_login_at', 'desc').limit(MAX_USERS)
    if (search) {
      const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`
      query = query.where((eb) => eb.or([eb('name', 'like', pattern), eb('email', 'like', pattern)]))
    }
    const rows = await query.execute()
    const ids = rows.map((u) => u.id)
    const used = ids.length
      ? localizeApps(await db.selectFrom('app_logins').innerJoin('apps', 'apps.id', 'app_logins.app_id')
        .select(['app_logins.user_id', 'apps.name', 'apps.translations'])
        .where('app_logins.user_id', 'in', ids).where('apps.id', '!=', config.clientId).execute(), admin.locale)
      : []
    res.type('html').send(renderAdminUsers(admin.locale, admin, rows.map((u) => ({
      id: uuidToString(u.id), name: u.name, email: u.email, admin: u.admin !== 0, lastLogin: u.last_login_at,
      state: u.deletion_requested_at ? 'deleting' : u.disabled_at ? 'blocked' : 'active',
      apps: used.filter((a) => a.user_id.equals(u.id)).map((a) => a.name),
    })), { search, limited: rows.length === MAX_USERS ? MAX_USERS : undefined, csrf: csrf(admin), notice: noticeOf(req) }))
  })

  // --- changes: only from our own pages, with the CSRF token of this administrator

  r.use(sameOriginPost(config.homeUrl), express.urlencoded({ extended: false, limit: '16kb' }), (req, res, next) => {
    if (req.method !== 'POST') {
      next()
      return
    }
    if (!checkCsrfToken(keys, 'admin', adminOf(req).sub, (req.body as Record<string, unknown> | undefined)?.['csrf'])) {
      res.status(403).type('text/plain').send('Invalid form')
      return
    }
    next()
  })
  const field = (req: Request, name: string): string | undefined => {
    const value = (req.body as Record<string, unknown> | undefined)?.[name]
    return typeof value === 'string' ? value : undefined
  }

  r.post('/apps/:id/texts', async (req, res) => {
    const app = await findApp(req.params.id)
    if (!app) {
      res.redirect(303, '/admin/apps')
      return
    }
    const text = (name: string) => (field(req, name) ?? '').replace(/\s+/g, ' ').trim()
    const each = (name: string) => ({ pl: text(`${name}_pl`), en: text(`${name}_en`) })
    const now: AppTexts = { name: each('name'), description: each('description'), listed: field(req, 'listed') === '1' }
    const before = textsOf(app)

    const fits = LOCALES.every((l) => now.name[l] && now.name[l].length <= APP_TEXT_MAX.name && now.description[l].length <= APP_TEXT_MAX.description)
    const problem: AdminNotice | undefined = !fits || !now.description.pl !== !now.description.en ? 'badTexts'
      // the privacy policy must describe every app on the home page
      : now.listed && !before.listed && !app.privacy ? 'noPrivacy' : undefined
    if (problem) {
      res.status(400).type('html').send(await appPage(req, app, problem, now))
      return
    }

    const changed = [
      ...(['name', 'description'] as const).filter((key) => LOCALES.some((l) => now[key][l] !== before[key][l])),
      ...(now.listed === before.listed ? [] : [now.listed ? 'listed' : 'unlisted']),
    ]
    if (changed.length) {
      await db.transaction().execute(async (trx) => {
        await trx.updateTable('apps').set({
          ...appTextColumns({ name: now.name, description: now.description.pl ? now.description : undefined }), listed: now.listed,
          // the policy does not show the description, so its date stays when nothing else changed
          ...(changed.join() === 'description' ? { updated_at: sql<Date>`updated_at` } : {}),
        }).where('id', '=', app.id).execute()
        await audit(trx, req, { event: 'app.changed', appId: app.id, details: { changed: changed.join(', ') } })
      })
    }
    res.redirect(303, `/admin/apps/${app.id}?notice=saved`)
  })

  /** A change of the access to one app: runs it and goes back to the page of the app with the notice it returned. */
  const appChange = (path: string, change: (req: Request, app: AppRow) => Promise<AdminNotice>) => {
    r.post(`/apps/:id/${path}`, async (req, res) => {
      const app = await findApp(req.params['id'])
      res.redirect(303, app ? `/admin/apps/${app.id}?notice=${app.login ? await change(req, app) : 'refused'}` : '/admin/apps')
    })
  }

  appChange('access', async (req, app) => {
    const access = APP_ACCESS.find((a): a is AppAccess => a === field(req, 'access'))
    if (!access) return 'refused'
    if (access !== app.access) {
      await db.transaction().execute(async (trx) => {
        await trx.updateTable('apps').set({ access }).where('id', '=', app.id).execute()
        await audit(trx, req, { event: 'access.changed', appId: app.id, details: { from: app.access, to: access } })
      })
    }
    return 'saved'
  })

  const grant = (req: Request, app: AppRow, userId: Buffer) => db.transaction().execute(async (trx) => {
    await grantAccess(trx, app.id, userId)
    await audit(trx, req, { event: 'access.granted', userId, appId: app.id })
  })

  appChange('grant', async (req, app) => {
    const user = await activeUser(field(req, 'user'))
    if (!user) return 'notFound'
    await grant(req, app, user.id)
    return 'granted'
  })

  appChange('invite', async (req, app) => {
    const email = normalizeEmail(field(req, 'email') ?? '')
    if (!email) return 'badEmail'
    // somebody the hub already knows gets access at once; the column ignores accents, so compare again
    const known = (await db.selectFrom('users').select(['id', 'email']).where('email', '=', email).where('disabled_at', 'is', null)
      .orderBy('last_login_at', 'desc').execute()).find((u) => u.email === email)
    if (known) {
      await grant(req, app, known.id)
      return 'granted'
    }
    await db.transaction().execute(async (trx) => {
      await inviteToApp(trx, app.id, email)
      await audit(trx, req, { event: 'invite.added', appId: app.id }) // no address in the log
    })
    return 'invited'
  })

  appChange('revoke', async (req, app) => {
    const id = field(req, 'user')
    if (!id || !UUID.test(id)) return 'notFound'
    const userId = uuidFromString(id)
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('app_access').where('app_id', '=', app.id).where('user_id', '=', userId).execute()
      await audit(trx, req, { event: 'access.revoked', userId, appId: app.id })
    })
    return 'saved'
  })

  appChange('uninvite', async (req, app) => {
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('app_invites').where('app_id', '=', app.id).where('email', '=', field(req, 'email') ?? '').execute()
      await audit(trx, req, { event: 'invite.removed', appId: app.id })
    })
    return 'saved'
  })

  r.post('/users/:id/block', async (req, res) => {
    const user = await activeUser(req.params.id)
    // administrators are managed on the command line; this also keeps you from blocking yourself
    if (!user || user.admin) {
      res.redirect(303, `/admin/users?notice=${user ? 'refused' : 'notFound'}`)
      return
    }
    const sub = uuidToString(user.id)
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ disabled_at: new Date() }).where('id', '=', user.id).execute()
      await trx.deleteFrom('hub_sessions').where('sub', '=', sub).execute()
      await audit(trx, req, { event: 'user.blocked', userId: user.id })
    })
    await deleteOidcDataOf(db, sub)
    res.redirect(303, '/admin/users?notice=saved')
  })

  r.post('/users/:id/unblock', async (req, res) => {
    const userId = UUID.test(req.params.id) ? uuidFromString(req.params.id) : undefined
    const done = userId && await db.transaction().execute(async (trx) => {
      // an account that is being deleted stays blocked
      const result = await trx.updateTable('users').set({ disabled_at: null })
        .where('id', '=', userId).where('disabled_at', 'is not', null).where('deletion_requested_at', 'is', null).executeTakeFirst()
      if (result.numUpdatedRows === 0n) return false
      await audit(trx, req, { event: 'user.unblocked', userId })
      return true
    })
    res.redirect(303, `/admin/users?notice=${done ? 'saved' : 'notFound'}`)
  })

  r.use((_req, res) => { res.redirect(303, '/admin/apps') })
  return r
}
