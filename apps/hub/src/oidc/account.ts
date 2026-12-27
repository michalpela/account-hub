import { canUseApp, uuidFromString, type Db } from '@account-hub/db'
import { sql } from 'kysely'
import type { Account, FindAccount } from 'oidc-provider'

/** Looks up an active user. Projects get `sub` = the hub user id; Google's own `sub` never leaves the hub. */
export function createFindAccount(db: Db): FindAccount {
  return async (ctx, sub): Promise<Account | undefined> => {
    let id: Buffer
    try {
      id = uuidFromString(sub)
    } catch {
      return undefined
    }
    const user = await db.selectFrom('users').select(['name', 'given_name', 'email', 'locale', 'picture_url'])
      .where('id', '=', id).where('disabled_at', 'is', null).executeTakeFirst()
    if (!user) return undefined
    // the code exchange: remember that this user logged in to this project, before the project gets the token
    const appId = ctx.oidc.route === 'token' ? ctx.oidc.client?.clientId : undefined
    if (appId) {
      // access taken away between the login and the code exchange
      if (!await canUseApp(db, id, appId)) return undefined
      await sql`INSERT INTO app_logins (user_id, app_id) VALUES (${id}, ${appId})
        ON DUPLICATE KEY UPDATE last_login_at = CURRENT_TIMESTAMP(3)`.execute(db)
    }
    return {
      accountId: sub,
      claims: () => ({
        sub,
        name: user.name,
        given_name: user.given_name ?? undefined,
        locale: user.locale,
        picture: user.picture_url ?? undefined,
        email: user.email,
        email_verified: true, // the hub accepts only verified Google addresses
      }),
    }
  }
}
