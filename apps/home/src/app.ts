import { createAuthClient, sqlStore, type AuthClient } from '@account-hub/auth-client'
import { appsOfUser, AUDIT_RETENTION_DAYS, localizeApps, mayUseApp, requestAccountDeletion, uuidFromString, type Db } from '@account-hub/db'
import { isLocale, pickLocale, type Locale } from '@account-hub/i18n'
import {
  BUILD_ID, brandRoutes, checkCsrfToken, createLogger, css, cssPath, csrfToken, floodLimit, sameOriginPost, securityHeaders, themeContext, themeRoute,
  type Logger,
} from '@account-hub/web'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import { CompiledQuery, sql } from 'kysely'
import { adminRoutes } from './admin.ts'
import type { HomeConfig } from './config.ts'
import {
  renderDeleteConfirm, renderDeleted, renderError, renderHome, renderLoginProblem, renderNotFound, renderPrivacy, renderSettings,
  renderTooManyRequests,
  type AppItem, type PrivacyApp, type Viewer,
} from './pages.ts'

/** Deleting the account needs a login at most this many seconds old. */
export const FRESH_LOGIN_SECONDS = 10 * 60

/** Date of the current privacy policy text; change it with every change of the text. Changes of app texts count by themselves. */
export const PRIVACY_UPDATED = new Date('2026-12-27T00:00:00Z')

/** floodLimit: requests per IP address per minute (tests set it lower). */
export type HomeDeps = { config: HomeConfig; db: Db; log?: Logger; fetch?: typeof fetch; floodLimit?: number }

export function createHomeApp({ config, db, log = createLogger(), fetch, floodLimit: perMinute = 300 }: HomeDeps): { app: Express; auth: AuthClient } {
  const browserLocale = (req: Request): Locale => pickLocale(req.get('accept-language'))

  const auth = createAuthClient({
    issuer: config.issuer,
    clientId: config.clientId,
    clientKey: config.clientKey,
    baseUrl: config.homeUrl,
    cookieSecret: config.cookieSecret,
    sessions: sqlStore(async (text, params) => (await db.executeQuery(CompiledQuery.raw(text, params))).rows),
    // the home page shares the hub database, so the local user id is the hub user id
    onLogin: (user) => Promise.resolve(user.sub),
    onLoginError: (req, res, kind) => {
      res.status(kind === 'cancelled' ? 200 : 400).type('html').send(renderLoginProblem(browserLocale(req), kind === 'cancelled'))
    },
    hubLogout: true,
    ...(fetch ? { fetch } : {}),
  })

  /** The logged in user from the database, or undefined (also when the account was blocked meanwhile). */
  async function viewerOf(req: Request): Promise<(Viewer & { id: Buffer; sub: string }) | undefined> {
    const current = auth.user(req)
    if (!current) return undefined
    const id = uuidFromString(current.sub)
    const user = await db.selectFrom('users').select(['name', 'given_name', 'email', 'locale', 'admin', 'disabled_at'])
      .where('id', '=', id).executeTakeFirst()
    if (!user || user.disabled_at) return undefined
    // older accounts get the first name at the next login; until then the first word of the name
    const firstName = user.given_name ?? user.name.split(/\s+/)[0] ?? user.name
    return { id, sub: current.sub, name: user.name, firstName, email: user.email, admin: user.admin !== 0, locale: isLocale(user.locale) ? user.locale : pickLocale(user.locale) }
  }

  const appColumns = ['apps.id', 'apps.name', 'apps.description', 'apps.translations', 'apps.url', 'app_icons.hash as icon'] as const

  async function appsFor(user: { id: Buffer; admin: boolean } | undefined, locale: Locale): Promise<{ mine: AppItem[]; available: AppItem[]; noLogin: AppItem[] }> {
    const mine = user
      ? await db.selectFrom('user_apps').innerJoin('apps', 'apps.id', 'user_apps.app_id')
        .leftJoin('app_icons', 'app_icons.app_id', 'apps.id').select(appColumns)
        .where('user_apps.user_id', '=', user.id).where('apps.login', '=', 1).where('apps.disabled_at', 'is', null)
        .where(mayUseApp(user)).execute()
      : []
    const mineIds = mine.map((a) => a.id)
    const listed = db.selectFrom('apps').leftJoin('app_icons', 'app_icons.app_id', 'apps.id').select(appColumns)
      .where('apps.listed', '=', 1).where('apps.disabled_at', 'is', null)
      .where('apps.id', '!=', config.clientId).where(mayUseApp(user))
    let available = listed.where('apps.login', '=', 1)
    if (mineIds.length) available = available.where('apps.id', 'not in', mineIds)
    return {
      mine: localizeApps(mine, locale),
      available: localizeApps(await available.execute(), locale),
      noLogin: localizeApps(await listed.where('apps.login', '=', 0).execute(), locale),
    }
  }

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // one hop: the LiteSpeed proxy on the hosting
  app.use(securityHeaders(config.homeUrl))
  app.use(floodLimit((req, res) => { res.type('html').send(renderTooManyRequests(browserLocale(req))) }, perMinute))
  app.use(themeContext())
  // the theme button; a theme is not personal data and changes nothing else, so no CSRF token is needed
  app.post('/theme', sameOriginPost(config.homeUrl), express.urlencoded({ extended: false, limit: '1kb' }), themeRoute(config.homeUrl))

  app.get('/health', async (_req, res) => {
    try {
      await sql`SELECT 1`.execute(db)
      res.json({ ok: true, build: BUILD_ID })
    } catch {
      res.status(503).json({ ok: false })
    }
  })
  app.get(cssPath, (_req, res) => {
    res.type('text/css').set('cache-control', 'public, max-age=31536000, immutable').send(css)
  })
  for (const route of brandRoutes()) app.get(route.path, route.handler)
  // public like the icon on the app's own site; a new picture has a new address
  app.get('/app-icons/:hash.png', async (req, res) => {
    const icon = await db.selectFrom('app_icons').select('png').where('hash', '=', req.params.hash).limit(1).executeTakeFirst()
    if (icon) res.type('image/png').set('cache-control', 'public, max-age=31536000, immutable').send(icon.png)
    else res.status(404).type('text/plain').send('Not found')
  })

  app.use(auth.router())
  app.use(auth.session())

  app.get('/', async (req, res) => {
    const viewer = await viewerOf(req)
    const locale = viewer?.locale ?? browserLocale(req)
    const apps = await appsFor(viewer, locale)
    res.type('html').send(renderHome(locale, viewer, apps, `${config.homeUrl}/og-image.png`))
  })

  app.get('/settings', auth.requireLogin(), async (req, res) => {
    const viewer = await viewerOf(req)
    if (!viewer) {
      res.redirect(303, '/')
      return
    }
    const csrf = csrfToken([config.cookieSecret], 'settings', viewer.sub)
    res.type('html').send(renderSettings(viewer.locale, viewer, csrf, req.query['saved'] === '1' ? 'saved' : undefined))
  })

  app.post('/settings/language', sameOriginPost(config.homeUrl), express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const viewer = await viewerOf(req)
    const body = req.body as Record<string, unknown> | undefined
    if (!viewer) {
      res.status(401).type('text/plain').send('Log in first')
      return
    }
    // a failed save shows the settings again with a red message and a fresh form
    const failed = (status: number) => {
      const csrf = csrfToken([config.cookieSecret], 'settings', viewer.sub)
      res.status(status).type('html').send(renderSettings(viewer.locale, viewer, csrf, 'failed'))
    }
    if (!checkCsrfToken([config.cookieSecret], 'settings', viewer.sub, body?.['csrf'])) {
      failed(403)
      return
    }
    const locale = body?.['locale']
    if (typeof locale !== 'string' || !isLocale(locale)) {
      failed(400)
      return
    }
    try {
      await db.updateTable('users').set({ locale }).where('id', '=', viewer.id).execute()
    } catch (error) {
      log.error('language not saved', { error })
      failed(500)
      return
    }
    res.redirect(303, '/settings?saved=1')
  })

  app.use('/admin', adminRoutes({ config, db, auth, viewerOf }))

  const isFresh = (req: Request) => {
    const current = auth.user(req)
    return current !== undefined && Date.now() - current.authTime.getTime() <= FRESH_LOGIN_SECONDS * 1000
  }

  app.get('/settings/delete', auth.requireLogin(), async (req, res) => {
    const viewer = await viewerOf(req)
    if (!viewer) {
      res.redirect(303, '/')
      return
    }
    // ask the hub to log in again (Google) if the last login is too old
    if (!isFresh(req)) {
      await auth.startLogin(res, { returnTo: '/settings/delete', maxAge: FRESH_LOGIN_SECONDS, locale: viewer.locale })
      return
    }
    const apps = (await appsOfUser(db, viewer.id, viewer.locale)).map((a) => a.name)
    const csrf = csrfToken([config.cookieSecret], 'delete', viewer.sub)
    res.type('html').send(renderDeleteConfirm(viewer.locale, viewer, apps, csrf, req.query['confirm'] === 'missing'))
  })

  app.post('/settings/delete', sameOriginPost(config.homeUrl), express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const viewer = await viewerOf(req)
    const body = req.body as Record<string, unknown> | undefined
    if (!viewer) {
      res.status(401).type('text/plain').send('Log in first')
      return
    }
    if (!checkCsrfToken([config.cookieSecret], 'delete', viewer.sub, body?.['csrf'])) {
      res.status(403).type('text/plain').send('Invalid form')
      return
    }
    if (!isFresh(req)) {
      res.redirect(303, '/settings/delete')
      return
    }
    if (body?.['confirm'] !== 'yes') {
      res.redirect(303, '/settings/delete?confirm=missing')
      return
    }
    await requestAccountDeletion(db, viewer.id, req.ip)
    log.info('account deletion requested', { ip: req.ip })
    // the session row is already gone; drop the cookie too
    res.clearCookie('__Host-session', { httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
    res.redirect(303, '/deleted')
  })

  // /prywatnosc is the address given to Google; /privacy is the same page
  app.get(['/prywatnosc', '/privacy'], async (req, res) => {
    const viewer = await viewerOf(req)
    const locale = viewer?.locale ?? browserLocale(req)
    const rows = await db.selectFrom('apps').select(['id', 'name', 'translations', 'url', 'login', 'privacy', 'updated_at'])
      .where('listed', '=', 1).where('disabled_at', 'is', null).where('id', '!=', config.clientId)
      .where(mayUseApp(viewer)).execute() // an app with limited access is described only to people who may use it
    const apps: PrivacyApp[] = localizeApps(rows, locale).map((row) => ({
      id: row.id, name: row.name, url: row.url, login: row.login !== 0,
      privacy: row.privacy ? JSON.parse(row.privacy) as PrivacyApp['privacy'] : {},
    }))
    // the policy changes with every change of an app text, so the date follows the newest app
    const updated = new Date(Math.max(PRIVACY_UPDATED.getTime(), ...rows.map((row) => row.updated_at.getTime())))
    res.type('html').send(renderPrivacy(locale, viewer, {
      ...config.privacy, updated, retentionDays: AUDIT_RETENTION_DAYS, apps,
    }))
  })

  app.get('/deleted', (req, res) => {
    res.type('html').send(renderDeleted(browserLocale(req)))
  })

  app.use(async (req, res) => {
    const viewer = await viewerOf(req).catch(() => undefined)
    res.status(404).type('html').send(renderNotFound(viewer?.locale ?? browserLocale(req), viewer))
  })

  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error)
      return
    }
    log.error('request failed', error, { method: req.method, path: req.path })
    res.status(500).type('html').send(renderError(browserLocale(req)))
  })

  return { app, auth }
}
