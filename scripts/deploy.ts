// npm run deploy [-- rollback] - builds the hub and the home page and sends them to the server over SSH.
// The server side is scripts/server/deploy.sh, the only command the deploy key may run (see README).
// Settings in the local .env: DEPLOY_SSH (user@host), DEPLOY_SSH_PORT (default 22), DEPLOY_SSH_KEY (key file).
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createReadStream, existsSync, rmSync } from 'node:fs'

const REQUIRED_CHECKS = ['check', 'gitleaks']

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

/** Deploy only what is in main on GitHub and passed CI, so the server never runs untested code. */
async function checkReadyToDeploy(): Promise<string> {
  if (git('status', '--porcelain') !== '') throw new Error('The working tree has changes; commit or stash them first.')
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('Deploy from the main branch.')
  git('fetch', '--quiet', 'origin', 'main')
  const sha = git('rev-parse', 'HEAD')
  if (sha !== git('rev-parse', 'origin/main')) throw new Error('Local main differs from origin/main; push or pull first.')

  const repo = /github\.com[/:]([^/]+\/[^/.]+)/.exec(git('remote', 'get-url', 'origin'))?.[1]
  if (!repo) throw new Error('origin is not a GitHub repository.')
  const response = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}/check-runs`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'account-hub-deploy' },
  })
  if (!response.ok) throw new Error(`Could not read the CI result (HTTP ${response.status}).`)
  const { check_runs: runs } = await response.json() as { check_runs: { name: string; conclusion: string | null }[] }
  for (const name of REQUIRED_CHECKS) {
    const run = runs.find((r) => r.name === name)
    if (run?.conclusion !== 'success') throw new Error(`CI check "${name}" of ${sha.slice(0, 7)} is ${run?.conclusion ?? 'missing'}.`)
  }
  return sha
}

function ssh(command: 'deploy' | 'rollback', bundle?: string): Promise<number> {
  const target = process.env['DEPLOY_SSH']
  if (!target || /[<>\s]/.test(target)) throw new Error('Set DEPLOY_SSH=user@host in .env.')
  const key = process.env['DEPLOY_SSH_KEY']
  const args = [
    // key only: a passphrase is asked for, a password never
    '-p', process.env['DEPLOY_SSH_PORT'] ?? '22', '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    ...(key ? ['-i', key, '-o', 'IdentitiesOnly=yes'] : []),
    target, command,
  ]
  const child = spawn('ssh', args, { stdio: [bundle ? 'pipe' : 'ignore', 'inherit', 'inherit'] })
  if (bundle && child.stdin) {
    // ssh may exit before reading the bundle; its exit code reports why
    child.stdin.on('error', () => {})
    createReadStream(bundle).pipe(child.stdin)
  }
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => { resolve(code ?? 1) })
  })
}

async function main(): Promise<number> {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const command = process.argv[2] ?? 'deploy'
  if (command === 'rollback') return ssh('rollback')
  if (command !== 'deploy') {
    console.error('Usage: npm run deploy [-- rollback]')
    return 2
  }

  const sha = await checkReadyToDeploy()
  console.log(`Deploying ${sha.slice(0, 7)} (CI passed).`)
  const built = spawnSync(process.execPath, ['scripts/build.ts'], { stdio: 'inherit' })
  if (built.status !== 0) return 1

  // a relative path: GNU tar (Git Bash) would read "C:\..." as a remote host
  const bundle = 'dist/deploy.tgz'
  try {
    const packed = spawnSync('tar', [
      '-czf', bundle, '--exclude=*.LEGAL.txt', '--exclude=.env*', '-C', 'dist', 'BUILD_ID', 'hub', 'home',
    ], { stdio: 'inherit' })
    if (packed.status !== 0) return 1
    return await ssh('deploy', bundle)
  } finally {
    rmSync(bundle, { force: true })
  }
}

main().then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
