import type { Locale, Translate } from '@account-hub/i18n'
import { html, type SafeHtml } from './html.ts'
import { brandHead, logo } from './brand.ts'
import { cssPath } from './style.ts'
import { currentTheme } from './theme.ts'

export type PageOptions = {
  locale: Locale
  t: Translate
  title: string
  body: SafeHtml
  /** Replaces the default header text, e.g. with a link home and a menu. */
  header?: SafeHtml
  /** Shown under the page before the copyright line, e.g. a link to the privacy policy. */
  footer?: SafeHtml
  /** Absolute URL of the picture shown when the page is shared (og:image). */
  ogImage?: string
  /** Page width on big screens: narrow for short forms (default), medium for settings, wide for lists and long texts. */
  width?: 'narrow' | 'medium' | 'wide'
}

export function page({ locale, t, title, body, header, footer, width = 'narrow', ogImage }: PageOptions): string {
  const theme = currentTheme()
  return '<!DOCTYPE html>' + html`<html lang="${locale}"${theme ? html` data-theme="${theme}"` : html``}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="same-origin">
<title>${title} · ${t('common.siteName')}</title>
<link rel="stylesheet" href="${cssPath}">
${brandHead(theme)}
${ogImage ? html`<meta property="og:title" content="${title}">
<meta property="og:image" content="${ogImage}">
` : html``}</head>
<body>
<header>${header ?? html`<span class="brand">${logo(t('common.accountName'))}</span>`}</header>
<main${width === 'narrow' ? html`` : html` class="${width}"`}><div class="card">${body}</div></main>
<footer>${footer ? html`${footer}<span class="sep" aria-hidden="true">·</span>` : html``}<span class="copyright">© ${new Date().getUTCFullYear()} ${logo(t('common.siteName'))}</span></footer>
</body>
</html>`.value
}
