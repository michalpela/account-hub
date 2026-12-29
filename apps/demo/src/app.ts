import { createAuthClient, memoryStore, type AuthClientOptions } from '@account-hub/auth-client'
import { pickLocale, translator } from '@account-hub/i18n'
import { brandRoutes, css, cssPath, floodLimit, html, page, securityHeaders, themeContext } from '@account-hub/web'
import express, { type Express } from 'express'

export type DemoConfig = Pick<AuthClientOptions, 'issuer' | 'clientId' | 'clientKey' | 'baseUrl' | 'cookieSecret' | 'fetch' | 'accessCheck'>

/**
 * The test page: a tiny project that only people with access may open. It shows how a project uses
 * auth-client with `accessCheck`, and it is never deployed.
 */
export function createDemoApp(config: DemoConfig): Express {
  const people = new Map<string, { name: string; locale: string | undefined }>()
  const auth = createAuthClient({
    accessCheck: true, ...config,
    // another name than on the home page: on localhost all ports share the cookies
    cookieName: 'demo',
    sessions: memoryStore(),
    hubLogout: true,
    onLogin: async (user) => {
      people.set(user.sub, { name: user.givenName ?? user.name, locale: user.locale })
      await auth.members.add(user.sub)
      return user.sub
    },
  })

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1)
  app.use(securityHeaders(config.baseUrl))
  app.use(floodLimit((_req, res) => { res.type('text/plain').send('Too many requests') }))
  app.use(themeContext())
  app.get(cssPath, (_req, res) => { res.type('text/css').send(css) })
  for (const route of brandRoutes()) app.get(route.path, route.handler)
  app.use(auth.router())
  app.use(auth.session())
  // one rule for the whole app: no page without a login
  app.use(auth.requireLogin())
  app.get('/', (req, res) => {
    const person = people.get(auth.user(req)?.sub ?? '')
    const locale = pickLocale(person?.locale, req.get('accept-language'))
    const t = translator(locale)
    res.type('html').send(page({
      locale, t, title: t('demo.title'),
      body: html`<h1>${t('demo.title')}</h1><p>${t('demo.text', { name: person?.name ?? '' })}</p>
<div class="actions"><form method="post" action="/auth/logout"><button type="submit">${t('home.logout')}</button></form></div>`,
    }))
  })
  return app
}
