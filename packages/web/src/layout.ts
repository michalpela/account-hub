import type { Locale, Translate } from '@account-hub/i18n'
import { html, type SafeHtml } from './html.ts'
import { cssPath } from './style.ts'

export type PageOptions = {
  locale: Locale
  t: Translate
  title: string
  body: SafeHtml
  /** Replaces the default header text, e.g. with a link home and a menu. */
  header?: SafeHtml
  /** Shown under the page, e.g. a link to the privacy policy. */
  footer?: SafeHtml
}

export function page({ locale, t, title, body, header, footer }: PageOptions): string {
  return '<!DOCTYPE html>' + html`<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${title} · ${t('common.siteName')}</title>
<link rel="stylesheet" href="${cssPath}">
</head>
<body>
<header>${header ?? html`<span>${t('common.accountName')}</span>`}</header>
<main><div class="card">${body}</div></main>
${footer ? html`<footer>${footer}</footer>` : html``}
</body>
</html>`.value
}
