import { LOCALES, translator, type Locale, type Translate } from '@account-hub/i18n'
import { html, page, type SafeHtml } from '@account-hub/web'

export type AppItem = { id: string; name: string; description: string | null; url: string }
export type Viewer = { name: string; email: string; locale: Locale }

// the logout form needs no token: auth-client accepts the post only from this site (Origin check)
function header(t: Translate, viewer: Viewer | undefined): SafeHtml {
  const nav = viewer
    ? html`<nav><a href="/settings">${t('home.settings')}</a><form method="post" action="/auth/logout"><button type="submit" class="link">${t('home.logout')}</button></form></nav>`
    : html`<nav><a href="/auth/login">${t('home.login')}</a></nav>`
  return html`<a href="/">${t('common.siteName')}</a>${nav}`
}

const appList = (t: Translate, apps: AppItem[], action: 'open' | 'start') => html`<ul class="apps">${apps.map((app) => html`
<li><span><strong>${app.name}</strong>${app.description ? html`<span class="muted">${app.description}</span>` : html``}</span>
<a class="button${action === 'start' ? ' secondary' : ''}" href="${app.url}">${t(action === 'open' ? 'home.open' : 'home.start')}</a></li>`)}</ul>`

export function renderHome(locale: Locale, viewer: Viewer | undefined, mine: AppItem[], available: AppItem[]): string {
  const t = translator(locale)
  const body = viewer
    ? html`
<h1>${t('home.hello', { name: viewer.name })}</h1>
<h2>${t('home.yourApps')}</h2>
${mine.length ? appList(t, mine, 'open') : html`<p class="muted">${t('home.noApps')}</p>`}
<h2>${t('home.available')}</h2>
${available.length ? appList(t, available, 'start') : html`<p class="muted">${t('home.noneAvailable')}</p>`}`
    : html`
<h1>${t('home.title')}</h1>
<p>${t('home.intro')}</p>
<div class="actions"><a class="button" href="/auth/login">${t('home.login')}</a></div>
${available.length ? html`<h2>${t('home.available')}</h2>${appList(t, available, 'start')}` : html``}`
  return page({ locale, t, title: t('home.title'), header: header(t, viewer), body })
}

export function renderSettings(locale: Locale, viewer: Viewer, csrf: string, saved: boolean): string {
  const t = translator(locale)
  const body = html`
<h1>${t('settings.title')}</h1>
${saved ? html`<p class="notice" role="status">${t('settings.saved')}</p>` : html``}
<h2>${t('settings.account')}</h2>
<dl><dt>${t('settings.name')}</dt><dd>${viewer.name}</dd><dt>${t('settings.email')}</dt><dd>${viewer.email}</dd></dl>
<p class="muted">${t('settings.fromGoogle')}</p>
<h2>${t('settings.language')}</h2>
<form method="post" action="/settings/language">
<input type="hidden" name="csrf" value="${csrf}">
<label for="locale">${t('settings.language')}</label>
<select id="locale" name="locale">${LOCALES.map((l) => html`<option value="${l}"${l === viewer.locale ? html` selected` : html``}>${t(`language.${l}`)}</option>`)}</select>
<p class="muted">${t('settings.languageHelp')}</p>
<div class="actions"><button type="submit">${t('settings.save')}</button></div>
</form>
<h2>${t('settings.deleteTitle')}</h2>
<p>${t('settings.deleteIntro')}</p>
<div class="actions"><a class="button secondary" href="/settings/delete">${t('settings.deleteStart')}</a></div>`
  return page({ locale, t, title: t('settings.title'), header: header(t, viewer), body })
}

export function renderDeleteConfirm(locale: Locale, viewer: Viewer, apps: string[], csrf: string, mustConfirm: boolean): string {
  const t = translator(locale)
  const body = html`
<h1>${t('deletion.title')}</h1>
<p>${t('deletion.explain')}</p>
${apps.length ? html`<ul>${apps.map((name) => html`<li>${name}</li>`)}</ul>` : html`<p class="muted">${t('deletion.noApps')}</p>`}
<p><strong>${t('deletion.final')}</strong></p>
${mustConfirm ? html`<p class="notice" role="alert">${t('deletion.mustConfirm')}</p>` : html``}
<form method="post" action="/settings/delete">
<input type="hidden" name="csrf" value="${csrf}">
<p><input type="checkbox" id="confirm" name="confirm" value="yes"> <label for="confirm" class="inline">${t('deletion.confirmLabel')}</label></p>
<div class="actions"><button type="submit">${t('deletion.confirm')}</button><a class="button secondary" href="/settings">${t('deletion.cancel')}</a></div>
</form>`
  return page({ locale, t, title: t('deletion.title'), header: header(t, viewer), body })
}

export function renderDeleted(locale: Locale): string {
  const t = translator(locale)
  return page({
    locale, t, title: t('deletion.doneTitle'), header: header(t, undefined),
    body: html`<h1>${t('deletion.doneTitle')}</h1><p>${t('deletion.doneText')}</p><div class="actions"><a class="button secondary" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderNotFound(locale: Locale, viewer: Viewer | undefined): string {
  const t = translator(locale)
  return page({
    locale, t, title: t('home.notFoundTitle'), header: header(t, viewer),
    body: html`<h1>${t('home.notFoundTitle')}</h1><p>${t('home.notFound')}</p><div class="actions"><a class="button" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderError(locale: Locale): string {
  const t = translator(locale)
  return page({
    locale, t, title: t('error.title'), header: header(t, undefined),
    body: html`<h1>${t('error.title')}</h1><p>${t('error.generic')}</p><div class="actions"><a class="button" href="/">${t('home.backHome')}</a></div>`,
  })
}

export function renderLoginProblem(locale: Locale, cancelled: boolean): string {
  const t = translator(locale)
  return page({
    locale, t, title: t(cancelled ? 'login.cancelledTitle' : 'login.failedTitle'), header: header(t, undefined),
    body: html`<h1>${t(cancelled ? 'login.cancelledTitle' : 'login.failedTitle')}</h1>
<p>${t(cancelled ? 'login.cancelledText' : 'login.failedText')}</p>
<div class="actions"><a class="button" href="/auth/login">${t('login.retry')}</a><a class="button secondary" href="/">${t('home.backHome')}</a></div>`,
  })
}
