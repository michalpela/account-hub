import { createHash } from 'node:crypto'

// One small stylesheet for every page. Served as a file, so the CSP needs no inline styles.
export const css = `
:root { color-scheme: light dark; --accent: #2457c5; --muted: #6b7280; --bg: #f6f7f9; --card: #fff; --text: #111827; }
@media (prefers-color-scheme: dark) { :root { --accent: #7aa2ff; --muted: #9ca3af; --bg: #0f1115; --card: #1a1d24; --text: #e5e7eb; } }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
header, main, footer { max-width: 40rem; margin: 0 auto; padding: 1rem; }
header { display: flex; justify-content: space-between; align-items: center; }
header a { color: inherit; font-weight: 600; text-decoration: none; }
.card { background: var(--card); border-radius: .75rem; padding: 1.5rem; box-shadow: 0 1px 3px rgb(0 0 0 / .12); }
h1 { font-size: 1.4rem; margin: 0 0 .75rem; }
p { margin: 0 0 1rem; }
.muted { color: var(--muted); font-size: .9rem; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1.25rem; }
.button, button { display: inline-block; font: inherit; padding: .6rem 1.1rem; border-radius: .5rem; border: 1px solid var(--accent);
  background: var(--accent); color: #fff; text-decoration: none; cursor: pointer; }
.button.secondary, button.secondary { background: transparent; color: var(--accent); }
form { margin: 0; }
footer { color: var(--muted); font-size: .85rem; }
footer form { display: inline; }
footer button { padding: .2rem .5rem; font-size: .85rem; }
`

/** Path with a content hash, so the file can be cached forever. */
export const cssPath = `/assets/style-${createHash('sha256').update(css).digest('hex').slice(0, 12)}.css`
