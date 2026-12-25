// npm run build - bundles each app into one file for the hosting (no npm install needed there).
import { randomBytes } from 'node:crypto'
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const apps = {
  hub: {
    entries: {
      server: 'apps/hub/src/server.ts',
      migrate: 'packages/db/src/cli/migrate.ts',
      app: 'apps/hub/src/cli/app.ts',
      keys: 'apps/hub/src/cli/generate-keys.ts',
      cron: 'apps/hub/src/cli/cron.ts',
    },
    env: 'apps/hub/.env.example',
  },
  home: {
    entries: { server: 'apps/home/src/server.ts' },
    env: 'apps/home/.env.example',
  },
}

// a random id, shown by /health, so the deploy script can tell that the restarted app runs this build
const buildId = `${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}-${randomBytes(4).toString('hex')}`

for (const [name, app] of Object.entries(apps)) {
  const out = `dist/${name}`
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  await build({
    entryPoints: app.entries,
    outdir: out,
    bundle: true,
    platform: 'node',
    target: 'node26',
    format: 'cjs',
    sourcemap: false,
    minify: false,
    legalComments: 'external',
    logLevel: 'warning',
    define: { __BUILD_ID__: JSON.stringify(buildId) },
  })
  writeFileSync(`${out}/package.json`, JSON.stringify({ name: `account-hub-${name}`, private: true, main: 'server.js' }, null, 2) + '\n')
  cpSync(app.env, `${out}/.env.example`)
  // logo and icons, read by the server from the assets folder next to it
  cpSync('packages/web/assets', `${out}/assets`, { recursive: true })
  console.log(`built ${out}`)
}
writeFileSync('dist/BUILD_ID', `${buildId}\n`)
console.log(`build ${buildId}`)
