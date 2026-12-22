// Minimal pages without inline scripts or styles. Step 8 replaces the text with translations.
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

const page = (title: string, body: string) =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<title>${escapeHtml(title)}</title></head><body><main>${body}</main></body></html>`

/** `form` comes from oidc-provider and holds only its own hidden fields (with the CSRF token). */
export const renderLogoutPage = (form: string) =>
  page('Log out', `<h1>Log out</h1>${form}` +
    '<button type="submit" form="op.logoutForm" name="logout" value="yes">Log out</button>' +
    '<button type="submit" form="op.logoutForm">Stay logged in</button>')

export const renderLogoutDonePage = () => page('Logged out', '<h1>You are logged out</h1>')

export const renderErrorPage = (error: string) =>
  page('Error', `<h1>Something went wrong</h1><p>${escapeHtml(error)}</p>`)
