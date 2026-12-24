import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Request, Response } from 'express'
import { html, type SafeHtml } from './html.ts'
import type { Theme } from './theme.ts'

/** The logo and icons of pepelke.com, served at these paths by the hub and the home page. */
const FILES: Record<string, string> = {
  '/favicon.ico': 'image/x-icon',
  '/favicon.svg': 'image/svg+xml',
  '/apple-touch-icon.png': 'image/png',
  '/icon-192.png': 'image/png',
  '/icon-512.png': 'image/png',
  '/og-image.png': 'image/png',
  '/site.webmanifest': 'application/manifest+json',
  '/img/logo-light.svg': 'image/svg+xml',
  '/img/logo-dark.svg': 'image/svg+xml',
}

/**
 * The folder of the running bundle. On the hosting the app is started by the LiteSpeed loader, so
 * process.argv[1] is the loader, not server.js; the CommonJS bundle still knows its own __dirname.
 */
function bundleDir(): string | undefined {
  // __dirname exists only in the CommonJS bundle, not when the TypeScript sources run as ES modules
  return typeof __dirname === 'string' ? __dirname : undefined
}

/**
 * The folder with the brand files: next to the bundled server on the hosting (dist/<app>/assets),
 * or packages/web/assets in the repository (local runs and tests start in the repository root).
 */
export function findAssetsDir(): string {
  const candidates = [
    ...(bundleDir() ? [join(bundleDir() ?? '', 'assets')] : []),
    ...(process.argv[1] ? [join(dirname(process.argv[1]), 'assets')] : []),
    join(process.cwd(), 'packages', 'web', 'assets'),
  ]
  const found = candidates.find((dir) => existsSync(join(dir, 'favicon.ico')))
  if (!found) throw new Error(`Brand files not found in: ${candidates.join(', ')}`)
  return found
}

export type BrandRoute = { path: string; handler: (req: Request, res: Response) => void }

/** Reads the brand files once at start and returns one route per file. */
export function brandRoutes(dir = findAssetsDir()): BrandRoute[] {
  return Object.entries(FILES).map(([path, type]) => {
    const body = readFileSync(join(dir, path))
    return {
      path,
      handler: (_req, res) => {
        // the names do not change with the content, so a day of caching is enough
        res.type(type).set('cache-control', 'public, max-age=86400').send(body)
      },
    }
  })
}

const HEADER_COLOR: Record<Theme, string> = { light: '#ffffff', dark: '#1b1d23' }

/** Links to the icons and the manifest for the page head; the browser bar takes the header color. */
export const brandHead = (theme: Theme | undefined): SafeHtml => html`<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
${theme
    ? html`<meta name="theme-color" content="${HEADER_COLOR[theme]}">`
    : html`<meta name="theme-color" content="${HEADER_COLOR.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${HEADER_COLOR.dark}" media="(prefers-color-scheme: dark)">`}`

/** The logo in both versions; the stylesheet shows the one for the current theme (system or picked). */
export const logo = (alt: string): SafeHtml => html`<img class="logo on-light" src="/img/logo-light.svg" alt="${alt}" width="479" height="74">
<img class="logo on-dark" src="/img/logo-dark.svg" alt="${alt}" width="479" height="74">`
