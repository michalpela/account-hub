// npm run app -- <command>. Manages the projects (OIDC clients) of the hub. Run it where the database is.
//   add <file.json> [--update]   add a project from a file, or change an existing one
//   list                         show projects, their key ids and number of users ("no login" for apps without login)
//   admin list                   show the administrators of the home page panel
//   admin add|remove <email>     give or take the administrator role (the person must have logged in before)
//   keygen <app-id>              print a new key pair for a project (nothing is saved); the private key line
//                                is HOME_CLIENT_KEY for the home page and HUB_CLIENT_KEY for any other project
import { readFileSync } from 'node:fs'
import { createDb, dbConfigFromEnv, loadEnv, setAdmin } from '@account-hub/db'
import { generateAppKey, listApps, parseAppSpec, saveApp } from '../apps.ts'

const USAGE = 'Usage: app add <file.json> [--update] | app list | app admin list | app admin add|remove <email> | app keygen <app-id>'

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args
  if (command === 'keygen') {
    const id = rest[0] ?? ''
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) {
      console.error(USAGE)
      return 2
    }
    const { privateJwk, publicJwk } = await generateAppKey(id)
    console.log('# For the .env file of the project (keep it secret, never commit it):')
    // the home page reads HOME_CLIENT_KEY, so locally it can share one .env with the hub
    const setting = id === 'home' ? 'HOME_CLIENT_KEY' : 'HUB_CLIENT_KEY'
    console.log(`${setting}='${JSON.stringify(privateJwk)}'`)
    console.log('')
    console.log('# For "jwks.keys" in the app file given to the hub (public, safe to share):')
    console.log(JSON.stringify(publicJwk))
    return 0
  }
  const [action, email, ...more] = rest
  const adminOk = command === 'admin' && !more.length && (action === 'list' ? !email : (action === 'add' || action === 'remove') && email)
  if (command !== 'add' && command !== 'list' && !adminOk) {
    console.error(USAGE)
    return 2
  }
  loadEnv()
  const db = createDb(dbConfigFromEnv())
  try {
    if (command === 'admin') {
      if (email) {
        await setAdmin(db, email, action === 'add')
        console.log(`Administrator ${email} ${action === 'add' ? 'added' : 'removed'}.`)
      } else {
        for (const user of await db.selectFrom('users').select(['name', 'email']).where('admin', '=', 1).orderBy('email').execute()) {
          console.log(`${user.email}\t${user.name}`)
        }
      }
      return 0
    }
    if (command === 'list') {
      for (const app of await listApps(db)) {
        const state = `${app.id}\t${app.disabled ? 'DISABLED' : 'active'}`
        console.log(app.login
          ? `${state}\t${String(app.users)} users\t${app.url}\tkeys: ${app.keys.join(', ')}${app.access === 'everyone' ? '' : `\taccess: ${app.access}`}`
          : `${state}\tno login\t${app.url}`)
      }
      return 0
    }
    const file = rest.find((a) => !a.startsWith('--'))
    const unknown = rest.filter((a) => a.startsWith('--') && a !== '--update')
    if (!file || unknown.length) {
      console.error(USAGE)
      return 2
    }
    const spec = parseAppSpec(readFileSync(file, 'utf8'))
    const done = await saveApp(db, spec, { update: rest.includes('--update') })
    console.log(`App "${spec.id}" ${done}.`)
    return 0
  } finally {
    await db.destroy()
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
