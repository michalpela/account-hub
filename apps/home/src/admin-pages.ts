import { APP_ACCESS, INVITE_DAYS, type AppAccess } from '@account-hub/db'
import { LOCALES, translator, type Locale, type Translate } from '@account-hub/i18n'
import { html, type SafeHtml } from '@account-hub/web'
import { header, view, type Viewer } from './pages.ts'

/** The result of a change, shown at the top of the next page. */
export type AdminNotice = 'saved' | 'granted' | 'invited' | 'badEmail' | 'badTexts' | 'notFound' | 'refused' | 'noPrivacy'

const notice = (t: Translate, kind: AdminNotice | undefined): SafeHtml => {
  if (!kind) return html``
  const good = kind === 'saved' || kind === 'granted' || kind === 'invited'
  return html`<p class="notice ${good ? 'success' : 'error'}" role="${good ? 'status' : 'alert'}">${t(`adminNotice.${kind}`)}</p>`
}

const tabs = (t: Translate, current: 'apps' | 'users') => html`<p class="tabs">${(['apps', 'users'] as const).map((tab) => html`
<a href="/admin/${tab}"${tab === current ? html` aria-current="page"` : html``}>${t(`admin.${tab}`)}</a>`)}</p>`

function adminPage(locale: Locale, viewer: Viewer, tab: 'apps' | 'users', body: (t: Translate) => SafeHtml): string {
  const t = translator(locale)
  return view({
    locale, t, title: t('admin.title'), header: header(t, viewer), width: 'wide',
    body: html`<h1>${t('admin.title')}</h1>${tabs(t, tab)}${body(t)}`,
  })
}

const day = (locale: Locale, date: Date) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'Europe/Warsaw' }).format(date)

/** A small form with one button; `label` also names what the button acts on, for screen readers. */
const button = (action: string, csrf: string, fields: Record<string, string>, text: string, label: string, kind = 'secondary') => html`
<form method="post" action="${action}"><input type="hidden" name="csrf" value="${csrf}">${Object.entries(fields).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}<button type="submit" class="${kind}" aria-label="${label}">${text}</button></form>`

export type AdminAppRow = { id: string; name: string; login: boolean; access: AppAccess; listed: boolean; disabled: boolean }

const flags = (t: Translate, app: { listed: boolean; disabled: boolean }) => [
  ...(app.disabled ? [t('admin.disabled')] : []), ...(app.listed ? [] : [t('admin.unlisted')]),
]

export function renderAdminApps(locale: Locale, viewer: Viewer, apps: AdminAppRow[]): string {
  return adminPage(locale, viewer, 'apps', (t) => (apps.length ? html`<ul class="rows">${apps.map((app) => html`
<li><span><strong>${app.name}</strong><span class="muted">${[app.login ? t(`adminAccess.${app.access}`) : t('admin.noLogin'), ...flags(t, app)].join(' · ')}</span></span>
<a class="button secondary" href="/admin/apps/${app.id}" aria-label="${t('admin.editOf', { name: app.name })}">${t('admin.edit')}</a></li>`)}</ul>`
    : html`<p class="muted">${t('home.noneAvailable')}</p>`))
}

type Person = { id: string; name: string; email: string }

/** The longest name and description, as in the app file and the database. */
export const APP_TEXT_MAX = { name: 100, description: 300 } as const

/** What the panel can change on the home page tile of an app. */
export type AppTexts = { name: Record<Locale, string>; description: Record<Locale, string>; listed: boolean }

export type AdminAppView = {
  id: string; name: string; login: boolean; texts: AppTexts; access: AppAccess; listed: boolean; disabled: boolean
  users: (Person & { blocked: boolean })[]
  invites: { email: string; expires: Date }[]
  /** Users who can still be added. */
  others: Person[]
}

export function renderAdminApp(locale: Locale, viewer: Viewer, app: AdminAppView, csrf: string, done: AdminNotice | undefined): string {
  const path = `/admin/apps/${app.id}`
  const token = html`<input type="hidden" name="csrf" value="${csrf}">`
  return adminPage(locale, viewer, 'apps', (t) => html`${notice(t, done)}
<h2>${app.name}</h2>
${flags(t, app).length ? html`<p class="muted">${flags(t, app).join(' · ')}</p>` : html``}
<section class="setting">
<div><h2>${t('admin.textsTitle')}</h2><p class="muted">${t('admin.textsHelp')}</p></div>
<form method="post" action="${path}/texts" class="stack">${token}${LOCALES.map((l) => html`
<div><label for="name-${l}">${t('admin.appName')} (${t(`language.${l}`)})</label>
<input type="text" id="name-${l}" name="name_${l}" lang="${l}" maxlength="${String(APP_TEXT_MAX.name)}" autocomplete="off" required value="${app.texts.name[l]}"></div>
<div><label for="description-${l}">${t('admin.appDescription')} (${t(`language.${l}`)})</label>
<textarea id="description-${l}" name="description_${l}" lang="${l}" rows="3" maxlength="${String(APP_TEXT_MAX.description)}">${app.texts.description[l]}</textarea></div>`)}
<div><input type="checkbox" id="listed" name="listed" value="1" aria-describedby="listed-help"${app.texts.listed ? html` checked` : html``}> <label for="listed" class="inline">${t('admin.listed')}</label>
<p class="muted" id="listed-help">${t('admin.listedHelp')}</p></div>
<div><button type="submit">${t('settings.save')}</button></div>
</form>
</section>
${app.login ? accessSections(t, locale, app, csrf) : html``}`)
}

/** Who may use the app; an app without login is open to everyone. */
function accessSections(t: Translate, locale: Locale, app: AdminAppView, csrf: string): SafeHtml {
  const path = `/admin/apps/${app.id}`
  const token = html`<input type="hidden" name="csrf" value="${csrf}">`
  return html`
<section class="setting">
<div><h2>${t('admin.whoTitle')}</h2><p class="muted">${t('admin.whoHelp')}</p></div>
<form method="post" action="${path}/access">${token}
<fieldset><legend class="hidden">${t('admin.whoTitle')}</legend>${APP_ACCESS.map((mode) => html`
<p><input type="radio" id="access-${mode}" name="access" value="${mode}"${mode === app.access ? html` checked` : html``}> <label for="access-${mode}" class="inline">${t(`adminAccess.${mode}`)}</label></p>`)}</fieldset>
<button type="submit">${t('settings.save')}</button>
</form>
</section>
<section class="setting">
<div><h2>${t('admin.addTitle')}</h2><p class="muted">${t('admin.addHelp', { days: INVITE_DAYS })}</p></div>
<div class="stack">
${app.others.length ? html`<form method="post" action="${path}/grant">${token}
<label for="user">${t('admin.addUser')}</label>
<div class="row"><select id="user" name="user" required><option value="">${t('admin.pickUser')}</option>${app.others.map((u) => html`<option value="${u.id}">${u.name} (${u.email})</option>`)}</select>
<button type="submit">${t('admin.add')}</button></div>
</form>` : html``}
<form method="post" action="${path}/invite">${token}
<label for="email">${t('admin.addEmail')}</label>
<div class="row"><input type="email" id="email" name="email" maxlength="254" autocomplete="off" required>
<button type="submit">${t('admin.add')}</button></div>
</form>
</div>
</section>
<section class="setting">
<div><h2>${t('admin.peopleTitle')}</h2><p class="muted">${t(app.access === 'selected' ? 'admin.peopleHelp' : 'admin.peopleUnused')}</p></div>
${app.users.length || app.invites.length ? html`<ul class="rows">${app.users.map((u) => html`
<li><span><strong>${u.name}</strong><span class="muted">${u.email}${u.blocked ? ` · ${t('adminState.blocked')}` : ''}</span></span>${button(`${path}/revoke`, csrf, { user: u.id }, t('admin.remove'), t('admin.removeOf', { name: u.name }), 'danger')}</li>`)}${app.invites.map((i) => html`
<li><span><strong>${i.email}</strong><span class="muted">${t('admin.waiting', { date: day(locale, i.expires) })}</span></span>${button(`${path}/uninvite`, csrf, { email: i.email }, t('admin.remove'), t('admin.removeOf', { name: i.email }), 'danger')}</li>`)}</ul>`
    : html`<p class="muted">${t('admin.nobody')}</p>`}
</section>`
}

export type AdminUserRow = Person & { admin: boolean; lastLogin: Date | null; state: 'active' | 'blocked' | 'deleting'; apps: string[] }

export function renderAdminUsers(
  locale: Locale, viewer: Viewer, users: AdminUserRow[],
  { search, limited, csrf, notice: done }: { search: string; limited: number | undefined; csrf: string; notice: AdminNotice | undefined },
): string {
  return adminPage(locale, viewer, 'users', (t) => html`${notice(t, done)}
<form method="get" action="/admin/users" role="search"><label for="q">${t('admin.search')}</label>
<div class="row"><input type="search" id="q" name="q" value="${search}" maxlength="100"><button type="submit" class="secondary">${t('admin.searchButton')}</button></div></form>
<p class="muted">${t('admin.blockHelp')}</p>
${limited ? html`<p class="muted">${t('admin.limited', { max: limited })}</p>` : html``}
${users.length ? html`<ul class="rows">${users.map((u) => html`
<li><span><strong>${u.name}</strong><span class="muted">${[
    u.email, ...(u.admin ? [t('admin.administrator')] : []), ...(u.state === 'active' ? [] : [t(`adminState.${u.state}`)]),
  ].join(' · ')}</span><span class="muted">${[
    ...(u.lastLogin ? [t('admin.lastLogin', { date: day(locale, u.lastLogin) })] : []),
    ...(u.apps.length ? [t('admin.usedApps', { apps: u.apps.join(', ') })] : []),
  ].join(' · ')}</span></span>${u.admin || u.state === 'deleting' ? html`` : u.state === 'blocked'
    ? button(`/admin/users/${u.id}/unblock`, csrf, {}, t('admin.unblock'), t('admin.unblockOf', { name: u.name }))
    : button(`/admin/users/${u.id}/block`, csrf, {}, t('admin.block'), t('admin.blockOf', { name: u.name }), 'danger')}</li>`)}</ul>`
    : html`<p class="muted">${t('admin.noUsers')}</p>`}`)
}
