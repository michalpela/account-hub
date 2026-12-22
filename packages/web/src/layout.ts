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
}

export function page({ locale, t, title, body, header }: PageOptions): string {
  return '<!DOCTYPE html>' + html`<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} · ${t('common.siteName')}</title>
<link rel="stylesheet" href="${cssPath}">
</head>
<body>
<header>${header ?? html`<span>${t('common.accountName')}</span>`}</header>
<main><div class="card">${body}</div></main>
</body>
</html>`.value
}
