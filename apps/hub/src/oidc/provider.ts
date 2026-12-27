import { canUseApp, uuidFromString, type Db } from '@account-hub/db'
import Provider, { interactionPolicy, type Configuration, type KoaContextWithOIDC } from 'oidc-provider'
import type { HubConfig } from '../config.ts'
import { createFindAccount } from './account.ts'
import { createAdapterFactory } from './adapter.ts'
import { pageLocale, renderAutoLogoutPage, renderErrorPage, renderLogoutDonePage, renderLogoutPage } from './pages.ts'

const MINUTE = 60
const DAY = 24 * 60 * MINUTE

export const SCOPES = ['openid', 'profile', 'email'] as const

// ctx.oidc is missing when an error happens before the provider has read the request
const localeOf = (ctx: KoaContextWithOIDC) => {
  const oidc = ctx.oidc as KoaContextWithOIDC['oidc'] | undefined
  return pageLocale(oidc?.params?.['ui_locales'], ctx.get('accept-language') || undefined)
}

/**
 * The steps before a code is issued: login, then "may this user use this app", then consent. The access step
 * runs for every login to an app, also when the user is already logged in at the hub (single sign-on).
 */
function loginSteps(db: Db) {
  const { base, Check, Prompt } = interactionPolicy
  const steps = base()
  steps.add(new Prompt({ name: 'access' }, new Check('no_access', 'The user may not use this app', 'access_denied', async (ctx) => {
    const userId = ctx.oidc.session?.accountId
    const appId = ctx.oidc.client?.clientId
    return !userId || !appId || !await canUseApp(db, uuidFromString(userId), appId)
  })), 1)
  return steps
}

export function createProvider(config: HubConfig, db: Db): Provider {
  const secure = config.issuer.startsWith('https://')
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, signed: true } as const

  const configuration: Configuration = {
    adapter: createAdapterFactory(db),
    findAccount: createFindAccount(db),
    jwks: config.signingKeys,
    cookies: {
      keys: config.cookieKeys,
      // __Host- needs Path=/, which only the session cookie has; interaction cookies use their own paths
      names: secure
        ? { session: '__Host-hub_session', interaction: '__Secure-hub_interaction', resume: '__Secure-hub_resume' }
        : { session: 'hub_session', interaction: 'hub_interaction', resume: 'hub_resume' },
      long: cookieOptions,
      short: cookieOptions,
    },
    routes: { jwks: '/.well-known/jwks.json' },
    scopes: [...SCOPES],
    claims: {
      openid: ['sub'],
      profile: ['name', 'given_name', 'locale', 'picture'],
      email: ['email', 'email_verified'],
    },
    // claims go into the ID token, because the userinfo endpoint is turned off
    conformIdTokenClaims: false,
    responseTypes: ['code'],
    clientAuthMethods: ['private_key_jwt'],
    pkce: { required: () => true },
    enabledJWA: {
      idTokenSigningAlgValues: ['ES256'],
      clientAuthSigningAlgValues: ['ES256'],
    },
    // no refresh tokens: the default issues them only for offline_access, which is not offered
    ttl: {
      AuthorizationCode: MINUTE,
      AccessToken: MINUTE, // issued by the protocol, but nothing accepts it
      IdToken: 5 * MINUTE,
      Interaction: 10 * MINUTE,
      Session: 30 * DAY,
      Grant: 30 * DAY,
    },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      introspection: { enabled: false },
      revocation: { enabled: false },
      registration: { enabled: false },
      claimsParameter: { enabled: false },
      requestObjects: { enabled: false },
      clientCredentials: { enabled: false },
      rpInitiatedLogout: {
        enabled: true,
        logoutSource: (ctx, form) => {
          // oidc-provider has checked the signature and audience of id_token_hint; it must also be for this user
          const hint = ctx.oidc.entities.IdTokenHint as { payload?: { sub?: unknown } } | undefined
          const sub = hint?.payload?.sub
          const own = typeof sub === 'string' && sub === ctx.oidc.session?.accountId
          ctx.body = own ? renderAutoLogoutPage(localeOf(ctx), form) : renderLogoutPage(localeOf(ctx), form)
        },
        postLogoutSuccessSource: (ctx) => { ctx.body = renderLogoutDonePage(localeOf(ctx)) },
      },
    },
    interactions: { policy: loginSteps(db), url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    renderError: (ctx: KoaContextWithOIDC, out) => {
      ctx.type = 'html'
      ctx.body = renderErrorPage(localeOf(ctx), 'generic', out.error)
    },
  }

  const provider = new Provider(config.issuer, configuration)
  // behind the LiteSpeed proxy: trust X-Forwarded-Proto and take only the last X-Forwarded-For entry
  provider.proxy = true
  provider.maxIpsCount = 1
  return provider
}
