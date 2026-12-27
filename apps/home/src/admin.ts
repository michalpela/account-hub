import type { AuthClient } from '@account-hub/auth-client'
import {
  APP_ACCESS, deleteOidcDataOf, grantAccess, inviteToApp, localizeApps, normalizeEmail, uuidFromString, uuidToString,
  type AppAccess, type Db,
} from '@account-hub/db'
import { checkCsrfToken, csrfToken, sameOriginPost } from '@account-hub/web'
import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { renderAdminApp, renderAdminApps, renderAdminUsers, type AdminNotice } from './admin-pages.ts'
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

const NOTICES: readonly AdminNotice[] = ['saved', 'granted', 'invited', 'badEmail', 'notFound', 'refused']

/**
 * The administrator panel: who may use which app, and blocking users. Keys, login addresses and the
 * administrator role are left to the command line on purpose, so a stolen session cannot change them.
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

  /** An app whose access can be set: with login, and not the home page itself. */
  const findApp = (id: unknown) => db.selectFrom('apps').select(['id', 'name', 'translations', 'access', 'listed', 'disabled_at'])
    .where('id', '=', String(id)).where('id', '!=', config.clientId).where('login', '=', 1).executeTakeFirst()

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

  r.get('/apps/:id', async (req, res) => {
    const admin = adminOf(req)
    const app = await findApp(req.params.id)
    if (!app) {
      res.redirect(303, '/admin/apps')
      return
    }
    const users = await db.selectFrom('app_access').innerJoin('users', 'users.id', 'app_access.user_id')
      .select(['users.id', 'users.name', 'users.email', 'users.disabled_at']).where('app_access.app_id', '=', app.id).orderBy('users.name').execute()
    const invites = await db.selectFrom('app_invites').select(['email', 'expires_at'])
      .where('app_id', '=', app.id).where('expires_at', '>', new Date()).orderBy('email').execute()
    const others = await db.selectFrom('users').select(['id', 'name', 'email'])
      .where('disabled_at', 'is', null).where('admin', '=', 0)
      .where('id', 'not in', db.selectFrom('app_access').select('user_id').where('app_id', '=', app.id))
      .orderBy('name').limit(MAX_CHOICES).execute()
    res.type('html').send(renderAdminApp(admin.locale, admin, {
      id: app.id, name: localizeApps([app], admin.locale)[0]?.name ?? app.name,
      access: app.access, listed: app.listed !== 0, disabled: app.disabled_at !== null,
      users: users.map((u) => ({ id: uuidToString(u.id), name: u.name, email: u.email, blocked: u.disabled_at !== null })),
      invites: invites.map((i) => ({ email: i.email, expires: i.expires_at })),
      others: others.map((u) => ({ id: uuidToString(u.id), name: u.name, email: u.email })),
    }, csrf(admin), noticeOf(req)))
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

  r.use(sameOriginPost(config.homeUrl), express.urlencoded({ extended: false, limit: '4kb' }), (req, res, next) => {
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

  type AppRow = NonNullable<Awaited<ReturnType<typeof findApp>>>
  /** A change of one app: runs it and goes back to the page of the app with the notice it returned. */
  const appChange = (path: string, change: (req: Request, app: AppRow) => Promise<AdminNotice>) => {
    r.post(`/apps/:id/${path}`, async (req, res) => {
      const app = await findApp(req.params['id'])
      res.redirect(303, app ? `/admin/apps/${app.id}?notice=${await change(req, app)}` : '/admin/apps')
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
