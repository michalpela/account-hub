import { INVITE_DAYS } from '@account-hub/db'
import { LOCALES, translator, type Locale, type Translate } from '@account-hub/i18n'
import { html, logo, page, themeButton, type PageOptions, type SafeHtml } from '@account-hub/web'

/** Every home page has the privacy policy link at the bottom. */
export const view = (options: Omit<PageOptions, 'footer'>) =>
  page({ ...options, footer: html`<a href="/prywatnosc">${options.t('privacy.link')}</a>` })

export type AppItem = { id: string; name: string; description: string | null; url: string; /** Hash of the picture. */ icon: string | null }
export type Viewer = { name: string; firstName: string; email: string; admin: boolean; locale: Locale }

// the logout form needs no token: auth-client accepts the post only from this site (Origin check)
export function header(t: Translate, viewer: Viewer | undefined): SafeHtml {
  const theme = themeButton({ toDark: t('common.toDark'), toLight: t('common.toLight') })
  const nav = viewer
    ? html`<nav>${theme}${viewer.admin ? html`<a href="/admin">${t('admin.link')}</a>` : html``}<a href="/settings">${t('home.settings')}</a><form method="post" action="/auth/logout"><button type="submit" class="link">${t('home.logout')}</button></form></nav>`
    : html`<nav>${theme}<a href="/auth/login">${t('home.loginShort')}</a></nav>`
  return html`<a href="/" class="brand">${logo(t('common.siteName'))}</a>${nav}`
}

/** The icon, name and description of an app; without an icon the first letter of the name. Decoration, so no alt text. */
const appInfo = ({ name, description, icon }: AppItem) => html`<div class="app">${icon
  ? html`<img class="app-icon" src="/app-icons/${icon}.png" alt="" width="48" height="48">`
  : html`<span class="app-icon" aria-hidden="true">${(Array.from(name)[0] ?? '').toUpperCase()}</span>`}
<div><strong>${name}</strong>${description ? html`<span class="muted">${description}</span>` : html``}</div></div>`

const appList = (t: Translate, apps: AppItem[], action: 'open' | 'start') => html`<ul class="apps">${apps.map((app) => html`
<li>${appInfo(app)}
<a class="button${action === 'start' ? ' secondary' : ''}" href="${app.url}">${t(action === 'open' ? 'home.open' : 'home.start')}</a></li>`)}</ul>`

// these apps are separate sites, so they open in a new tab and say so (U+FE0E: a plain arrow, not an emoji);
// they may have no link to our privacy policy, so the link is here
const noLoginSection = (t: Translate, apps: AppItem[]) => (apps.length ? html`<h2>${t('home.noLogin')}</h2>
<ul class="apps">${apps.map((app) => html`
<li>${appInfo(app)}
<div class="new-tab"><a class="button" href="${app.url}" target="_blank" rel="noopener" aria-describedby="new-tab-${app.id}">${t('home.open')} <span class="arrow" aria-hidden="true">↗\uFE0E</span></a>
<small id="new-tab-${app.id}">${t('home.newTab')}</small>
<a class="privacy" href="/prywatnosc#app-${app.id}" aria-label="${t('home.privacyOf', { name: app.name })}">${t('home.privacy')}</a></div></li>`)}</ul>` : html``)

/** noLogin: apps that work without the account; they are in none of the other lists. */
export type HomeApps = { mine: AppItem[]; available: AppItem[]; noLogin: AppItem[] }

export function renderHome(locale: Locale, viewer: Viewer | undefined, { mine, available, noLogin }: HomeApps, ogImage?: string): string {
  const t = translator(locale)
  const body = viewer
    ? html`
<h1>${t('home.hello', { name: viewer.firstName })}</h1>
<h2>${t('home.yourApps')}</h2>
${mine.length ? appList(t, mine, 'open') : html`<p class="muted">${t('home.noApps')}</p>`}
<h2>${t('home.available')}</h2>
${available.length ? appList(t, available, 'start') : html`<p class="muted">${t('home.noneAvailable')}</p>`}
${noLoginSection(t, noLogin)}`
    : html`
<h1>${t('home.title')}</h1>
<p>${t('home.intro')}</p>
<div class="actions"><a class="button" href="/auth/login">${t('home.login')}</a></div>
${noLoginSection(t, noLogin)}
${available.length ? html`<h2>${t('home.available')}</h2>${appList(t, available, 'start')}` : html``}`
  return view({ locale, t, title: t('home.title'), header: header(t, viewer), body, width: 'wide', ...(ogImage ? { ogImage } : {}) })
}

/** A message at the top of the settings page after a save. */
export type SettingsNotice = 'saved' | 'failed' | undefined

export function renderSettings(locale: Locale, viewer: Viewer, csrf: string, notice: SettingsNotice): string {
  const t = translator(locale)
  const body = html`
<h1>${t('settings.title')}</h1>
${notice === 'saved' ? html`<p class="notice success" role="status">${t('settings.saved')}</p>` : html``}
${notice === 'failed' ? html`<p class="notice error" role="alert">${t('settings.saveFailed')}</p>` : html``}
<section class="setting">
<div><h2>${t('settings.account')}</h2><p class="muted">${t('settings.fromGoogle')}</p></div>
<dl><dt>${t('settings.name')}</dt><dd>${viewer.name}</dd><dt>${t('settings.email')}</dt><dd>${viewer.email}</dd></dl>
</section>
<section class="setting">
<div><h2><label for="locale">${t('settings.language')}</label></h2><p class="muted">${t('settings.languageHelp')}</p></div>
<form method="post" action="/settings/language" class="row">
<input type="hidden" name="csrf" value="${csrf}">
<select id="locale" name="locale">${LOCALES.map((l) => html`<option value="${l}"${l === viewer.locale ? html` selected` : html``}>${t(`language.${l}`)}</option>`)}</select>
<button type="submit">${t('settings.save')}</button>
</form>
</section>
<section class="setting danger">
<div><h2>${t('settings.deleteTitle')}</h2><p class="muted">${t('settings.deleteIntro')}</p></div>
<div><a class="button danger" href="/settings/delete">${t('settings.deleteStart')}</a></div>
</section>`
  return view({ locale, t, title: t('settings.title'), header: header(t, viewer), body, width: 'wide' })
}

export function renderDeleteConfirm(locale: Locale, viewer: Viewer, apps: string[], csrf: string, mustConfirm: boolean): string {
  const t = translator(locale)
  const body = html`
<h1>${t('deletion.title')}</h1>
<p>${t('deletion.explain')}</p>
${apps.length ? html`<ul>${apps.map((name) => html`<li>${name}</li>`)}</ul>
<p>${t('deletion.shared')}</p>` : html`<p class="muted">${t('deletion.noApps')}</p>`}
<p class="warning" role="note"><span class="warning-icon" aria-hidden="true">!</span><strong>${t('deletion.final')}</strong></p>
${mustConfirm ? html`<p class="notice error" role="alert">${t('deletion.mustConfirm')}</p>` : html``}
<form method="post" action="/settings/delete">
<input type="hidden" name="csrf" value="${csrf}">
<p><input type="checkbox" id="confirm" name="confirm" value="yes"> <label for="confirm" class="inline">${t('deletion.confirmLabel')}</label></p>
<div class="actions"><button type="submit" class="danger solid">${t('deletion.confirm')}</button><a class="button secondary" href="/settings">${t('deletion.cancel')}</a></div>
</form>`
  return view({ locale, t, title: t('deletion.title'), header: header(t, viewer), body, width: 'wide' })
}

export function renderDeleted(locale: Locale): string {
  const t = translator(locale)
  return view({
    locale, t, title: t('deletion.doneTitle'), header: header(t, undefined),
    body: html`<h1>${t('deletion.doneTitle')}</h1><p>${t('deletion.doneText')}</p><div class="actions"><a class="button secondary" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderNotFound(locale: Locale, viewer: Viewer | undefined): string {
  const t = translator(locale)
  return view({
    locale, t, title: t('home.notFoundTitle'), header: header(t, viewer),
    body: html`<h1>${t('home.notFoundTitle')}</h1><p>${t('home.notFound')}</p><div class="actions"><a class="button" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderError(locale: Locale): string {
  const t = translator(locale)
  return view({
    locale, t, title: t('error.title'), header: header(t, undefined),
    body: html`<h1>${t('error.title')}</h1><p>${t('error.generic')}</p><div class="actions"><a class="button" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderTooManyRequests(locale: Locale): string {
  const t = translator(locale)
  return view({
    locale, t, title: t('error.tooManyRequestsTitle'), header: header(t, undefined),
    body: html`<h1>${t('error.tooManyRequestsTitle')}</h1><p>${t('error.tooManyRequests')}</p>`,
  })
}

export function renderLoginProblem(locale: Locale, cancelled: boolean): string {
  const t = translator(locale)
  return view({
    locale, t, title: t(cancelled ? 'login.cancelledTitle' : 'login.failedTitle'), header: header(t, undefined),
    body: html`<h1>${t(cancelled ? 'login.cancelledTitle' : 'login.failedTitle')}</h1>
<p>${t(cancelled ? 'login.cancelledText' : 'login.failedText')}</p>
<div class="actions"><a class="button" href="/auth/login">${t('login.retry')}</a><a class="button secondary" href="/">${t('home.backHome')}</a></div>`,
  })
}

/** An app on the privacy page, with its own text in each language. */
export type PrivacyApp = { id: string; name: string; url: string; login: boolean; privacy: Partial<Record<Locale, string>> }

export type PrivacyInfo = { controller: string; email: string; updated: Date; retentionDays: number; apps: PrivacyApp[] }

// a blank line in the app text starts a new paragraph
const paragraphs = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => html`<p>${p}</p>`)

// apps without login open in a new tab, as on the home page; the arrow says so to screen readers too
const privacyAppLink = (t: Translate, app: PrivacyApp) => (app.login
  ? html`<a href="${app.url}">${app.name}</a>`
  : html`<a href="${app.url}" target="_blank" rel="noopener">${app.name} <span role="img" aria-label="${t('home.newTab')}" title="${t('home.newTab')}">↗\uFE0E</span></a>`)

const privacySections = (t: Translate, locale: Locale, apps: PrivacyApp[]) => apps.map((app) => html`
<section id="app-${app.id}"><h3>${privacyAppLink(t, app)}</h3>
${paragraphs(app.privacy[locale] ?? app.privacy.en ?? app.privacy.pl ?? '')}</section>`)

export function renderPrivacy(locale: Locale, viewer: Viewer | undefined, info: PrivacyInfo): string {
  const t = translator(locale)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(info.updated)
  const withLogin = info.apps.filter((app) => app.login)
  const noLogin = info.apps.filter((app) => !app.login)
  const body = html`
<h1>${t('privacy.title')}</h1>
<p class="muted">${t('privacy.updated', { date })}</p>
<p>${t('privacy.intro')}</p>
<h2>${t('privacy.controllerTitle')}</h2>
<p>${t('privacy.controller', { controller: info.controller })}</p>
<p>${t('privacy.contact')} <a href="mailto:${info.email}">${info.email}</a></p>
<h2>${t('privacy.dataTitle')}</h2>
<ul><li>${t('privacy.dataGoogle')}</li><li>${t('privacy.dataAccount')}</li><li>${t('privacy.dataInvites')}</li><li>${t('privacy.dataSecurity')}</li></ul>
<p>${t('privacy.dataNo')}</p>
<h2>${t('privacy.purposeTitle')}</h2>
<ul><li>${t('privacy.purposeService')}</li><li>${t('privacy.purposeAccess')}</li><li>${t('privacy.purposeSecurity')}</li></ul>
<h2>${t('privacy.sharingTitle')}</h2>
<ul><li>${t('privacy.sharingApps')}</li><li>${t('privacy.sharingGoogle')}</li><li>${t('privacy.sharingHosting')}</li></ul>
<h2>${t('privacy.cookiesTitle')}</h2>
<p>${t('privacy.cookies')}</p>
<h2>${t('privacy.retentionTitle')}</h2>
<ul><li>${t('privacy.retentionAccount')}</li><li>${t('privacy.retentionInvites', { days: INVITE_DAYS })}</li><li>${t('privacy.retentionLogs', { days: info.retentionDays })}</li><li>${t('privacy.retentionSessions')}</li></ul>
<h2>${t('privacy.rightsTitle')}</h2>
<p>${t('privacy.rights')}</p>
<p>${t('privacy.complaint')}</p>
<h2>${t('privacy.deletionTitle')}</h2>
<p>${t('privacy.deletion')}</p>
${withLogin.length || !noLogin.length ? html`<h2>${t('privacy.appsTitle')}</h2>` : html``}
${withLogin.length ? html`<p>${t('privacy.apps')}</p>${privacySections(t, locale, withLogin)}` : html``}
${noLogin.length ? html`<h2>${t('privacy.noLoginTitle')}</h2><p>${t('privacy.noLogin')}</p>${privacySections(t, locale, noLogin)}` : html``}
${info.apps.length ? html`` : html`<p class="muted">${t('privacy.noApps')}</p>`}
<h2>${t('privacy.changesTitle')}</h2>
<p>${t('privacy.changes')}</p>`
  return view({ locale, t, title: t('privacy.title'), header: header(t, viewer), body, width: 'wide' })
}
