import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Loads .env from next to the running script (the bundled app on the hosting),
 * or else from the current folder (the repository root in local development).
 */
export function loadEnv(): void {
  for (const file of [join(dirname(process.argv[1] ?? '.'), '.env'), '.env']) {
    if (existsSync(file)) {
      process.loadEnvFile(file)
      return
    }
  }
}
