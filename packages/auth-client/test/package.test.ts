import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { currentRelease, packAuthClient, savedRelease } from '../../../scripts/pack-auth-client.ts'

// inside the repository, so the unpacked package finds jose, openid-client and express in node_modules
const dir = 'dist/test-auth-client'
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('auth-client package', () => {
  it('has a new version for every change of the code', () => {
    // if this fails: raise "version" in packages/auth-client/package.json and run npm run auth-client:pack
    expect(currentRelease()).toEqual(savedRelease())
  })

  it('works as plain JavaScript with types in another project', async () => {
    rmSync(dir, { recursive: true, force: true })
    const installed = `${dir}/node_modules/@account-hub/auth-client`
    mkdirSync(installed, { recursive: true })
    const file = packAuthClient(dir)
    expect(file).toBe(`${dir}/auth-client-${currentRelease().version}.tgz`)
    execFileSync('tar', ['-xzf', file, '-C', installed, '--strip-components=1'])
    const manifest = JSON.parse(readFileSync(`${installed}/package.json`, 'utf8')) as Record<string, unknown>
    expect(manifest).not.toHaveProperty('private')
    expect(manifest['dependencies']).toMatchObject({ jose: expect.stringMatching(/^\^\d/) as unknown })

    writeFileSync(`${dir}/project.ts`, `import { createAuthClient, memoryStore, type AuthClient } from '@account-hub/auth-client'
export const make = (clientKey: string): AuthClient => createAuthClient({
  issuer: 'https://konto.test', clientId: 'x', clientKey, baseUrl: 'https://x.test', cookieSecret: 'x'.repeat(32),
  sessions: memoryStore(), accessCheck: true, onLogin: (user) => Promise.resolve(user.sub),
})
// @ts-expect-error the types are really there: sessions is missing
createAuthClient({ issuer: 'https://konto.test' })
`)
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--ignoreConfig', '--module', 'esnext',
      '--moduleResolution', 'bundler', '--target', 'es2022', '--types', 'node', `${dir}/project.ts`], { encoding: 'utf8' })
    const lib = await import(pathToFileURL(resolve(installed, 'dist/index.js')).href) as Record<string, unknown>
    expect(Object.keys(lib).sort()).toEqual(['SQL_SCHEMA', 'createAuthClient', 'hashId', 'memoryStore', 'safeReturnTo', 'sqlStore'])
  }, 60_000)
})
