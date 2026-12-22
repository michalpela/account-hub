import { uuidFromString, type Db } from '@account-hub/db'
import type { Account, FindAccount } from 'oidc-provider'

/** Looks up an active user. Projects get `sub` = the hub user id; Google's own `sub` never leaves the hub. */
export function createFindAccount(db: Db): FindAccount {
  return async (_ctx, sub): Promise<Account | undefined> => {
    let id: Buffer
    try {
      id = uuidFromString(sub)
    } catch {
      return undefined
    }
    const user = await db.selectFrom('users').select(['name', 'email', 'locale', 'picture_url'])
      .where('id', '=', id).where('disabled_at', 'is', null).executeTakeFirst()
    if (!user) return undefined
    return {
      accountId: sub,
      claims: () => ({
        sub,
        name: user.name,
        locale: user.locale,
        picture: user.picture_url ?? undefined,
        email: user.email,
        email_verified: true, // the hub accepts only verified Google addresses
      }),
    }
  }
}
