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
h2 { font-size: 1.1rem; margin: 1.75rem 0 .5rem; }
h2:first-child { margin-top: 0; }
nav { display: flex; gap: .75rem; align-items: center; }
nav form { display: inline; }
nav a, .link { color: var(--accent); background: none; border: 0; padding: 0; font: inherit; cursor: pointer; text-decoration: none; }
.apps { list-style: none; padding: 0; margin: 0; }
.apps li { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: .75rem 0; border-top: 1px solid rgb(127 127 127 / .2); }
.apps li:first-child { border-top: 0; }
.apps strong { display: block; }
label { display: block; font-weight: 600; margin-bottom: .35rem; }
label.inline { display: inline; font-weight: 400; }
select { font: inherit; padding: .5rem; border-radius: .5rem; border: 1px solid var(--muted); background: var(--card); color: var(--text); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; margin: 0 0 1rem; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
.notice { padding: .5rem .75rem; border-radius: .5rem; background: rgb(36 87 197 / .12); }
footer form { display: inline; }
footer button { padding: .2rem .5rem; font-size: .85rem; }
`

/** Path with a content hash, so the file can be cached forever. */
export const cssPath = `/assets/style-${createHash('sha256').update(css).digest('hex').slice(0, 12)}.css`
