// npm run build - bundles each app into one file for the hosting (no npm install needed there).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const apps = {
  hub: { entry: 'apps/hub/src/server.ts', env: 'apps/hub/.env.example' },
}

for (const [name, app] of Object.entries(apps)) {
  const out = `dist/${name}`
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  await build({
    entryPoints: { server: app.entry, migrate: 'packages/db/src/cli/migrate.ts' },
    outdir: out,
    bundle: true,
    platform: 'node',
    target: 'node26',
    format: 'cjs',
    sourcemap: false,
    minify: false,
    legalComments: 'external',
    logLevel: 'warning',
  })
  writeFileSync(`${out}/package.json`, JSON.stringify({ name: `account-hub-${name}`, private: true, main: 'server.js' }, null, 2) + '\n')
  cpSync(app.env, `${out}/.env.example`)
  console.log(`built ${out}`)
}
