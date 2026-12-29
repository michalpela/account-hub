import { createHash } from 'node:crypto'

// One small stylesheet for every page, phones first; wider screens get more room and app tiles.
// Served as a file, so the CSP needs no inline styles.
// Colors of the dark theme. Used when the system is dark (and the user did not pick light),
// or when the user picked dark with the theme button (<html data-theme="dark">).
const dark = `
  color-scheme: dark;
  --accent: #b8f35a; --accent-hover: #cdf78a; --on-accent: #111216;
  --muted: #a1a8b3; --bg: #111216; --card: #1b1d23; --text: #f5f5f7;
  --line: rgb(245 245 247 / .14); --notice: rgb(184 243 90 / .12);
  --danger: #f97066; --danger-bg: rgb(249 112 102 / .12); --danger-line: #8a3b36; --success: #b8f35a; --success-bg: rgb(184 243 90 / .12);
`

export const css = `
/* Light theme in the colors of the logo (green #47750A on light backgrounds) */
:root {
  color-scheme: light;
  --accent: #47750a; --accent-hover: #3a6008; --on-accent: #fff;
  --muted: #5f6672; --bg: #f3f4f5; --card: #fff; --text: #111216;
  --line: rgb(17 18 22 / .12); --notice: rgb(71 117 10 / .1);
  --danger: #b42318; --danger-bg: rgb(180 35 24 / .08); --danger-line: #ec9c95; --success: #2f6b0a; --success-bg: rgb(71 117 10 / .12);
  --radius: .75rem; --gap: 1rem; --narrow: 34rem; --medium: 44rem; --wide: 72rem;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {${dark}} }
:root[data-theme="dark"] {${dark}}

/* Only the logo and the theme button that fit the current theme are shown */
.on-dark, .to-light { display: none !important; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .on-light, :root:not([data-theme="light"]) .to-dark { display: none !important; }
  :root:not([data-theme="light"]) .on-dark { display: block !important; }
  :root:not([data-theme="light"]) .to-light { display: inline-flex !important; }
}
:root[data-theme="dark"] .on-light, :root[data-theme="dark"] .to-dark { display: none !important; }
:root[data-theme="dark"] .on-dark { display: block !important; }
:root[data-theme="dark"] .to-light { display: inline-flex !important; }

/* Base: phones first */
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column;
  font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  background: var(--bg); color: var(--text);
}
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: .25rem; }

header {
  position: sticky; top: 0; z-index: 1;
  display: flex; justify-content: space-between; align-items: center; gap: var(--gap);
  min-height: 3.5rem; padding: .5rem max(1rem, env(safe-area-inset-right)) .5rem max(1rem, env(safe-area-inset-left));
  padding-top: max(.5rem, env(safe-area-inset-top));
  background: var(--card); border-bottom: 1px solid var(--line);
}
header > a, header > span { color: inherit; font-weight: 700; text-decoration: none; white-space: nowrap; }
.brand { display: inline-flex; align-items: center; min-height: 2.75rem; }
.logo { display: block; height: 1.5rem; width: auto; }
.theme { display: inline-flex; }
.theme button { width: 2.75rem; min-height: 2.75rem; padding: 0; border: 0; border-radius: .5rem; background: none; color: var(--text); }
.theme svg { width: 1.25rem; height: 1.25rem; }
footer .copyright { display: inline-flex; align-items: center; gap: .4rem; vertical-align: middle; }
footer .logo { height: .9rem; opacity: .85; }
/* small phones: only the mark of the logo in the header, so the menu fits */
@media (max-width: 29.99rem) {
  header .logo { width: 1.7rem; height: 1.5rem; object-fit: cover; object-position: left center; }
}
nav { display: flex; gap: .25rem; align-items: center; }
nav form { display: inline; }
nav a, .link {
  display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 .6rem; border-radius: .5rem;
  color: var(--accent); background: none; border: 0; font: inherit; cursor: pointer; text-decoration: none;
}

main { flex: 1; width: 100%; max-width: var(--narrow); margin: 0 auto; padding: .75rem; }
main.medium { max-width: var(--medium); }
main.wide { max-width: var(--wide); }
.card { background: var(--card); border-radius: var(--radius); padding: 1.25rem; box-shadow: 0 1px 3px rgb(0 0 0 / .1); }

footer {
  width: 100%; max-width: var(--wide); margin: 0 auto; text-align: center;
  padding: 1rem 1rem max(1rem, env(safe-area-inset-bottom)); color: var(--muted); font-size: .875rem;
}
footer a { display: inline-block; padding: .5rem 0; color: inherit; }
footer .sep { margin: 0 .6rem; }
footer form { display: inline; }
footer button { padding: .2rem .5rem; font-size: .85rem; }

h1 { font-size: 1.4rem; line-height: 1.25; margin: 0 0 .75rem; overflow-wrap: anywhere; }
h2 { font-size: 1.1rem; margin: 1.75rem 0 .5rem; }
h2:first-child { margin-top: 0; }
h3 { font-size: 1rem; margin: 1.25rem 0 .35rem; }
p { margin: 0 0 1rem; }
ul { padding-left: 1.25rem; }
li { margin: .2rem 0; }
.muted { color: var(--muted); font-size: .9rem; }
.notice { padding: .6rem .8rem; border-radius: .5rem; background: var(--notice); }
.notice.success { background: var(--success-bg); color: var(--success); }
.notice.error { background: var(--danger-bg); color: var(--danger); }
/* a step that cannot be undone */
.warning {
  display: flex; gap: .75rem; align-items: flex-start; padding: .9rem 1rem; margin: 1.25rem 0;
  border: 1px solid var(--danger-line); border-left: 4px solid var(--danger); border-radius: .5rem;
  background: var(--danger-bg); color: var(--danger);
}
.warning-icon {
  flex: 0 0 auto; display: inline-flex; justify-content: center; align-items: center;
  width: 1.5rem; height: 1.5rem; border-radius: 50%; background: var(--danger); color: var(--card); font-weight: 700;
}

/* Buttons: full width and easy to tap on phones */
.actions { display: flex; flex-direction: column; gap: .6rem; margin-top: 1.25rem; }
.actions > form { display: contents; }
.button, button {
  display: inline-flex; justify-content: center; align-items: center; min-height: 2.75rem;
  font: inherit; font-weight: 600; padding: .55rem 1.1rem; border-radius: .5rem; border: 1px solid var(--accent);
  background: var(--accent); color: var(--on-accent); text-decoration: none; cursor: pointer; text-align: center;
  touch-action: manipulation;
}
.button.secondary, button.secondary { background: transparent; color: var(--accent); }
form { margin: 0; }
.button.danger, button.danger { background: transparent; border-color: var(--danger); color: var(--danger); }
.button.danger.solid, button.danger.solid { background: var(--danger); color: #fff; }

/* Settings: one section per topic; on desktop the title and help on the left, the controls on the right */
.setting { padding: 1.25rem 0; border-top: 1px solid var(--line); }
.setting:first-of-type { border-top: 0; padding-top: .25rem; }
.notice + .setting { border-top: 0; }
.setting h2 { margin: 0 0 .35rem; }
.setting h2 label { display: inline; font-weight: inherit; margin: 0; }
.setting p { margin: 0 0 .75rem; }
.setting dl { margin: 0; }
.setting.danger { margin-top: .5rem; padding: 1.25rem; border: 1px solid var(--danger); border-radius: var(--radius); background: var(--danger-bg); }
.setting.danger h2 { color: var(--danger); }
.setting .button { width: 100%; }
.row { display: flex; flex-direction: column; gap: .6rem; }

/* App lists: rows on phones, tiles on bigger screens */
.apps { list-style: none; padding: 0; margin: 0; }
.apps li {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .5rem 1rem;
  margin: 0; padding: .85rem 0; border-top: 1px solid var(--line);
}
.apps li:first-child { border-top: 0; }
.app { flex: 1 1 14rem; min-width: 0; display: flex; align-items: center; gap: .85rem; }
.app > div { min-width: 0; }
.app .muted { display: block; line-height: 1.4; }
.app-icon {
  flex: 0 0 auto; display: flex; justify-content: center; align-items: center; width: 3rem; height: 3rem; border-radius: .7rem;
  background: var(--notice); color: var(--accent); font-size: 1.35rem; font-weight: 700; user-select: none;
}
.apps strong { display: block; overflow-wrap: anywhere; }
.apps .button { flex: 0 0 auto; }
/* a button that opens a new tab, with a short note under it */
.new-tab { display: flex; flex-direction: column; align-items: flex-start; gap: .25rem; }
.new-tab small { color: var(--muted); font-size: .8rem; line-height: 1.3; }
.new-tab .arrow { margin-left: .35rem; }
.new-tab .privacy { padding: .25rem 0; color: var(--muted); font-size: .8rem; }

/* Admin panel: tabs and lists of people or apps, one row each */
.tabs { display: flex; gap: .25rem; border-bottom: 1px solid var(--line); }
.tabs a { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 .9rem; text-decoration: none; border-bottom: 3px solid transparent; }
.tabs a[aria-current] { border-color: var(--accent); font-weight: 600; }
.rows { list-style: none; padding: 0; margin: 0; }
.rows li {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .5rem 1rem;
  margin: 0; padding: .75rem 0; border-top: 1px solid var(--line);
}
.rows li:first-child { border-top: 0; }
.rows li > span { flex: 1 1 14rem; min-width: 0; overflow-wrap: anywhere; }
.rows strong, .rows .muted { display: block; }
.stack { display: flex; flex-direction: column; gap: 1.25rem; }
fieldset { border: 0; margin: 0; padding: 0; }
fieldset p { margin: 0 0 .6rem; }
.hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

label { display: block; font-weight: 600; margin-bottom: .35rem; }
label.inline { display: inline; font-weight: 400; }
input[type="checkbox"], input[type="radio"] { width: 1.25rem; height: 1.25rem; vertical-align: middle; accent-color: var(--accent); }
select, textarea, input[type="text"], input[type="email"], input[type="search"] {
  width: 100%; min-height: 2.75rem; font: inherit; padding: .5rem; border-radius: .5rem;
  border: 1px solid var(--muted); background: var(--card); color: var(--text);
}
textarea { display: block; resize: vertical; }
dl { display: grid; grid-template-columns: 1fr; gap: .1rem; margin: 0 0 1rem; }
dt { color: var(--muted); font-size: .9rem; }
dd { margin: 0 0 .5rem; overflow-wrap: anywhere; }
section[id] { scroll-margin-top: 4.5rem; }

/* Small tablets and up */
@media (min-width: 40rem) {
  main { padding: 1.5rem 1rem; }
  .card { padding: 2rem; }
  .actions { flex-direction: row; flex-wrap: wrap; align-items: center; }
  .actions > form { display: block; }
  select { width: auto; min-width: 14rem; }
  dl { grid-template-columns: max-content 1fr; gap: .35rem 1.25rem; }
  dd { margin: 0; }
  .row { flex-direction: row; align-items: center; }
  .setting .button { width: auto; }
  .row input { flex: 1; min-width: 0; }
  /* the delete box: text on the left, the button on the right */
  .setting.danger { display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; padding: 1.25rem 1.5rem; }
  .setting.danger p { margin: 0; }
  .setting.danger .button { white-space: nowrap; }
}

/* Desktop: header content as wide as the page, more air, app tiles in a grid */
@media (min-width: 64rem) {
  .logo { height: 1.75rem; }
  /* lines the header up with the card below it */
  header { padding-left: max(1.5rem, calc((100% - var(--wide)) / 2 + 1.5rem)); padding-right: max(1.5rem, calc((100% - var(--wide)) / 2 + 1.5rem)); }
  main { padding: 2.5rem 1.5rem; }
  .card { padding: 2.5rem 3rem; }
  h1 { font-size: 1.85rem; margin-bottom: 1rem; }
  h2 { font-size: 1.2rem; }
  .apps { display: grid; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); gap: 1rem; }
  .apps li, .apps li:first-child {
    flex-direction: column; align-items: stretch; justify-content: space-between; gap: 1rem;
    padding: 1.25rem; border: 1px solid var(--line); border-radius: var(--radius);
  }
  .app { flex: 0 0 auto; }
  .apps .button { align-self: flex-start; }
  /* settings in two equal halves: the title and help on the left, the controls on the right */
  .setting, .setting.danger {
    display: grid; grid-template-columns: 1fr 1fr; gap: 3rem; align-items: start; padding: 1.75rem 0;
  }
  .setting > div:first-child p { margin: 0; }
  .setting .row select, .setting .row input { flex: 1; min-width: 0; }
  /* the delete section: only a light red line above it instead of a box */
  .setting.danger {
    margin-top: 0; border: 0; border-top: 1px solid var(--danger-line); border-radius: 0; background: none;
  }
  .setting.danger .button { justify-self: start; }
}

/* Hover effects only where there is a mouse */
@media (hover: hover) {
  .button, button, nav a, .link, .apps li { transition: background-color .15s, border-color .15s, color .15s; }
  .button:hover, button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  .button.secondary:hover, button.secondary:hover { background: var(--notice); color: var(--accent); }
  .button.danger:hover, button.danger:hover { background: var(--danger-bg); border-color: var(--danger); color: var(--danger); }
  .button.danger.solid:hover, button.danger.solid:hover { background: var(--danger); filter: brightness(.9); color: #fff; }
  nav a:hover, .link:hover, .theme button:hover { background: var(--notice); }
  footer a:hover { color: var(--text); }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`

/** Path with a content hash, so the file can be cached forever. */
export const cssPath = `/assets/style-${createHash('sha256').update(css).digest('hex').slice(0, 12)}.css`
