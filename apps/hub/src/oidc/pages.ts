import { pickLocale, translator, type Locale } from '@account-hub/i18n'
import { AUTOSUBMIT_SCRIPT, html, page, raw, type SafeHtml } from '@account-hub/web'

export type ErrorKind = 'sessionExpired' | 'generic'

const render = (locale: Locale, title: (t: ReturnType<typeof translator>) => string, body: (t: ReturnType<typeof translator>) => SafeHtml) => {
  const t = translator(locale)
  return page({ locale, t, title: title(t), body: body(t) })
}

/** Language for pages shown before we know the user: ui_locales from the project, then the browser. */
export const pageLocale = (uiLocales: unknown, acceptLanguage: string | undefined): Locale =>
  pickLocale(typeof uiLocales === 'string' ? uiLocales : undefined, acceptLanguage)

/** `form` comes from oidc-provider and holds only its own hidden fields (with the CSRF token). */
export const renderLogoutPage = (locale: Locale, form: string) => render(locale, (t) => t('logout.title'), (t) => html`
<h1>${t('logout.question')}</h1>
${raw(form)}
<div class="actions">
<button type="submit" form="op.logoutForm" name="logout" value="yes">${t('logout.confirm')}</button>
<button type="submit" form="op.logoutForm" class="secondary">${t('logout.stay')}</button>
</div>`)

/**
 * The logout started on a project page with its ID token: the form confirms the logout by itself.
 * Without JavaScript the user sees one button.
 */
export const renderAutoLogoutPage = (locale: Locale, form: string) => render(locale, (t) => t('logout.title'), (t) => html`
<h1>${t('logout.progress')}</h1>
${raw(form
    .replace('<form id="op.logoutForm"', '<form id="op.logoutForm" data-autosubmit')
    .replace('</form>', '<input type="hidden" name="logout" value="yes"/></form>'))}
<noscript><div class="actions"><button type="submit" form="op.logoutForm">${t('logout.confirm')}</button></div></noscript>
<script>${raw(AUTOSUBMIT_SCRIPT)}</script>`)

export const renderLogoutDonePage = (locale: Locale) => render(locale, (t) => t('logout.doneTitle'), (t) => html`
<h1>${t('logout.doneTitle')}</h1>
<p>${t('logout.doneText')}</p>`)

export const renderErrorPage = (locale: Locale, kind: ErrorKind, code?: string) =>
  render(locale, (t) => t('error.title'), (t) => html`
<h1>${t('error.title')}</h1>
<p>${t(kind === 'sessionExpired' ? 'error.sessionExpired' : 'error.generic')}</p>
${code ? html`<p class="muted">${t('error.code', { code })}</p>` : null}`)

export const renderTooManyRequestsPage = (locale: Locale) =>
  render(locale, (t) => t('error.tooManyRequestsTitle'), (t) => html`
<h1>${t('error.tooManyRequestsTitle')}</h1>
<p>${t('error.tooManyRequests')}</p>`)

/** The user is logged in but may not use the app. `email` helps people who have more than one Google account. */
export const renderNoAccessPage = (locale: Locale, email: string, uid: string, csrf: string, homeUrl?: string) =>
  render(locale, (t) => t('access.title'), (t) => html`
<h1>${t('access.title')}</h1>
<p>${t('access.text', { email })}</p>
<div class="actions">
<form method="post" action="/interaction/${uid}/switch"><input type="hidden" name="csrf" value="${csrf}"><button type="submit">${t('access.switch')}</button></form>
${homeUrl ? html`<a class="button secondary" href="${homeUrl}/">${t('home.backHome')}</a>` : null}
</div>`)

export type LoginProblem = 'cancelled' | 'failed' | 'emailNotVerified' | 'accountDisabled' | 'accountDeleting'

/** Shown when a Google login did not work; the user can try again or go back to the project. */
export function renderLoginProblemPage(locale: Locale, problem: LoginProblem, uid: string, csrf: string): string {
  // while the old account is being deleted, trying again a few minutes later makes a new one
  const retry = problem === 'cancelled' || problem === 'failed' || problem === 'accountDeleting'
  return render(locale, (t) => t(problem === 'cancelled' ? 'login.cancelledTitle' : 'login.failedTitle'), (t) => html`
<h1>${t(problem === 'cancelled' ? 'login.cancelledTitle' : 'login.failedTitle')}</h1>
<p>${t(({
    cancelled: 'login.cancelledText', failed: 'login.failedText',
    emailNotVerified: 'login.emailNotVerifiedText', accountDisabled: 'login.accountDisabledText',
    accountDeleting: 'login.accountDeletingText',
  } as const)[problem])}</p>
<div class="actions">
${retry ? html`<a class="button" href="/interaction/${uid}">${t('login.retry')}</a>` : null}
<form method="post" action="/interaction/${uid}/abort"><input type="hidden" name="csrf" value="${csrf}"><button type="submit" class="secondary">${t('login.backToApp')}</button></form>
</div>`)
}
