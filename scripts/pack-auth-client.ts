// npm run auth-client:pack - makes dist/auth-client-<version>.tgz, a normal npm package for the projects.
// A project keeps the file in its own repository and installs it with "file:vendor/auth-client-<version>.tgz".
//
// packages/auth-client/release.json remembers a hash of the code of the last version. When the code changes, the
// version in package.json must go up too (a test checks it), so two different packages never have the same version.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PACKAGE = 'packages/auth-client'

type Release = { version: string; hash: string }
type Manifest = { version: string; description: string; dependencies: Record<string, string>; peerDependencies: Record<string, string> }

// the same hash on every system, whatever line endings git uses there
const read = (file: string) => readFileSync(join(PACKAGE, file), 'utf8').replaceAll('\r\n', '\n')
const manifest = () => JSON.parse(read('package.json')) as Manifest

/** The version and a hash of everything that ends up in the package and can change how it works. */
export function currentRelease(): Release {
  const { version, dependencies, peerDependencies } = manifest()
  const hash = createHash('sha256').update(JSON.stringify({ dependencies, peerDependencies }))
  for (const file of readdirSync(join(PACKAGE, 'src')).sort()) hash.update(`\0${file}\0${read(`src/${file}`)}`)
  return { version, hash: hash.digest('hex') }
}

export const savedRelease = () => JSON.parse(read('release.json')) as Release

/** Compiles the package and packs it into `outDir`. Returns the path of the .tgz file. */
export function packAuthClient(outDir = 'dist'): string {
  const { version, description, dependencies, peerDependencies } = manifest()
  const work = `${outDir}/auth-client-work`
  const root = `${work}/package`
  rmSync(work, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', `${PACKAGE}/tsconfig.build.json`, '--outDir', `${root}/dist`], { stdio: 'inherit' })
  // tsc changes "./x.ts" to "./x.js" in the code, but not in the type files
  for (const file of readdirSync(`${root}/dist`).filter((f) => f.endsWith('.d.ts'))) {
    const path = `${root}/dist/${file}`
    writeFileSync(path, readFileSync(path, 'utf8').replace(/(from '\.\/[\w-]+)\.ts'/g, "$1.js'"))
  }
  writeFileSync(`${root}/package.json`, JSON.stringify({
    name: '@account-hub/auth-client', version, description, license: 'MIT', type: 'module',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    // a project may take newer fixes of these libraries by itself
    dependencies: Object.fromEntries(Object.entries(dependencies).map(([name, v]) => [name, `^${v}`])),
    peerDependencies,
  }, null, 2) + '\n')
  copyFileSync(`${PACKAGE}/README.md`, `${root}/README.md`)
  copyFileSync('LICENSE', `${root}/LICENSE`)
  const out = `${outDir}/auth-client-${version}.tgz`
  // relative paths: GNU tar (Git Bash) would read "C:\..." as a remote host
  execFileSync('tar', ['-czf', out, '-C', work, 'package'], { stdio: 'inherit' })
  rmSync(work, { recursive: true, force: true })
  return out
}

if (import.meta.main) {
  const now = currentRelease()
  const saved = savedRelease()
  if (now.hash !== saved.hash) {
    if (now.version === saved.version) {
      console.error(`The code of auth-client changed after version ${saved.version}. Raise "version" in ${PACKAGE}/package.json first.`)
      process.exit(1)
    }
    writeFileSync(`${PACKAGE}/release.json`, `${JSON.stringify(now, null, 2)}\n`)
    console.log(`release.json updated to ${now.version}; commit it together with the change`)
  }
  console.log(packAuthClient())
}
