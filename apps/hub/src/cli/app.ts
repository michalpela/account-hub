// npm run app -- <command>. Manages the projects (OIDC clients) of the hub. Run it where the database is.
//   add <file.json> [--update [--texts]]
//                                add a project from a file, or change an existing one; an update keeps the name,
//                                description and "listed" (see the administrator panel) unless --texts is given;
//                                both download the icon again, so run the update after the icon changes
//   list                         show projects, their key ids and number of users ("no login" for apps without login)
//   import-users <app-id> <users.json> <result.json> [--dry-run]
//                                create hub accounts for the users of a project that had its own Google login;
//                                the result has the hub id of each user (--dry-run saves nothing)
//   admin list                   show the administrators of the home page panel
//   admin add|remove <email>     give or take the administrator role (the person must have logged in before)
//   keygen <app-id>              print a new key pair for a project (nothing is saved); the private key line
//                                is HOME_CLIENT_KEY for the home page and HUB_CLIENT_KEY for any other project
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createDb, dbConfigFromEnv, loadEnv, setAdmin } from '@account-hub/db'
import { generateAppKey, listApps, parseAppSpec, saveApp } from '../apps.ts'
import { saveIcon } from '../icons.ts'
import { importUsers, parseImport } from '../import-users.ts'

const USAGE = 'Usage: app add <file.json> [--update [--texts]] | app list | app admin list | app admin add|remove <email> | app keygen <app-id>'
  + ' | app import-users <app-id> <users.json> <result.json> [--dry-run]'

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
  const dryRun = rest.includes('--dry-run')
  const [importTo, usersFile, resultFile, ...others] = rest.filter((a) => a !== '--dry-run')
  const importOk = command === 'import-users' && importTo && usersFile && resultFile && !others.length
  if (command !== 'add' && command !== 'list' && !adminOk && !importOk) {
    console.error(USAGE)
    return 2
  }
  loadEnv()
  const db = createDb(dbConfigFromEnv())
  try {
    if (importOk) {
      const users = parseImport(readFileSync(usersFile, 'utf8'))
      // checked before anything is saved, so the ids are never lost
      if (!dryRun && existsSync(resultFile)) throw new Error(`${resultFile} already exists`)
      const results = await importUsers(db, importTo, users, { dryRun })
      const created = results.filter((r) => r.created).length
      if (!dryRun) writeFileSync(resultFile, `${JSON.stringify(results, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
      console.log(`${dryRun ? 'Dry run, nothing saved: ' : ''}${String(created)} new accounts, ${String(results.length - created)} already at the hub.`)
      if (!dryRun) console.log(`Hub ids written to ${resultFile}. Delete ${usersFile} when you are done: it has personal data.`)
      return 0
    }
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
    const unknown = rest.filter((a) => a.startsWith('--') && a !== '--update' && a !== '--texts')
    const update = rest.includes('--update')
    const texts = rest.includes('--texts')
    if (!file || unknown.length || (texts && !update)) {
      console.error(USAGE)
      return 2
    }
    const spec = parseAppSpec(readFileSync(file, 'utf8'))
    const done = await saveApp(db, spec, { update, texts })
    console.log(`App "${spec.id}" ${done}.`)
    if (update && !texts) console.log('The name, description and "listed" were kept. Use --texts to take them from the file.')
    try {
      await saveIcon(db, spec.id, spec.icon)
    } catch (error) {
      // the app itself is saved: a missing icon must not stop, for example, a change of its keys
      console.error(`The icon was NOT saved (${error instanceof Error ? error.message : String(error)}): ${spec.icon ?? ''}`)
      return 1
    }
    if (spec.icon) console.log('Icon saved.')
    return 0
  } finally {
    await db.destroy()
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
