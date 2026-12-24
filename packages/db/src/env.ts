import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The folder of the running bundle. On the hosting the app is started by the LiteSpeed loader, so
 * process.argv[1] is the loader, not server.js; the CommonJS bundle still knows its own __dirname.
 */
function bundleDir(): string | undefined {
  // __dirname exists only in the CommonJS bundle, not when the TypeScript sources run as ES modules
  return typeof __dirname === 'string' ? __dirname : undefined
}

/**
 * Loads .env from next to the bundle or the running script (the app on the hosting),
 * or else from the current folder (the repository root in local development).
 */
export function loadEnv(): void {
  const dirs = [bundleDir(), process.argv[1] ? dirname(process.argv[1]) : undefined, '.']
  for (const file of dirs.filter((dir) => dir !== undefined).map((dir) => join(dir, '.env'))) {
    if (existsSync(file)) {
      process.loadEnvFile(file)
      return
    }
  }
}
