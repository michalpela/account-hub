# @account-hub/auth-client

Log in to a `pepelke.com` project with the account hub (`konto.pepelke.com`), for Express 5 apps.

The project gets its own session cookie (`__Host-session`, no `Domain`). Sessions are kept in the
project's database; the cookie value is stored only as a SHA-256 hash.

## Install

In the account-hub repository `npm run auth-client:pack` makes `dist/auth-client-<version>.tgz`. Copy the file to the
project, for example to `vendor/`, commit it there and install it:

```sh
npm install ./vendor/auth-client-1.0.0.tgz
```

For a new version replace the file and install again. Projects take a new version when they want to; the hub keeps
working with the older ones.

After a change of the code raise `version` in `packages/auth-client/package.json` and run the command again: it also
updates `release.json`. Without a new version the tests fail.

## Set up

1. At the hub: `node app.js keygen <project-id>` prints the project's key pair. Put the private key in the
   project `.env` as `HUB_CLIENT_KEY`, and the public key in the app file for `node app.js add`.
2. In the project database, create the tables from `SQL_SCHEMA`.
3. In the project:

```ts
import { createAuthClient, sqlStore } from '@account-hub/auth-client'

const auth = createAuthClient({
  issuer: 'https://konto.pepelke.com',
  clientId: 'rozliczka',
  clientKey: process.env.HUB_CLIENT_KEY,          // private JWK, never commit it
  baseUrl: 'https://rozliczka.pepelke.com',       // callback: <baseUrl>/auth/callback
  cookieSecret: process.env.AUTH_COOKIE_SECRET,   // at least 32 random characters
  sessions: sqlStore((sql, params) => pool.query(sql, params).then(([rows]) => rows)),
  onLogin: async (user) => findOrCreateLocalUser(user), // returns the local user id
  onDeleteUser: async (sub) => deleteOrAnonymize(sub),  // the user deleted the account at the hub
})

app.set('trust proxy', 1)
app.use(auth.router())   // /auth/login, /auth/callback, /auth/logout, /auth/hub/delete-user
app.use(auth.session())
app.get('/groups', auth.requireLogin(), (req, res) => { const { userId } = auth.user(req)!; /* ... */ })
```

The mysql2 pool must use UTC (`timezone: 'Z'`).

## What it does

- Login: Authorization Code with PKCE, `state` and `nonce`; the project authenticates with its private key
  (`private_key_jwt`). The pending login is kept in a short encrypted cookie, so a callback opened in another
  browser is refused.
- `return_to` after login accepts only local paths.
- A new session id on every login; sessions end after 7 days without use or 30 days in total.
- Logout is a `POST /auth/logout` from the project's own pages (other sites are refused).
- With `hubLogout: true` the logout also ends the hub session. The session keeps the ID token of the login
  and sends it to the hub (`id_token_hint`), so the hub logs out at once instead of asking. A logout link
  without the token (for example from another site) still makes the hub ask first.
- `auth.startLogin(res, { maxAge: 300 })` asks the hub for a fresh login, for example before deleting data.
- `POST /auth/hub/delete-user`: the hub sends a signed token (`typ: account-deletion+jwt`) when a user
  deletes the whole account. The token is checked with the hub keys and used only once.
- `accessCheck: true`, for apps that not everyone may use: asks the hub on requests of logged in users if they
  still have access and keeps a "yes" for a minute. Without access the session ends, and the next login shows
  the reason at the hub. If the hub does not answer, the last "yes" counts for 5 more minutes; after that logged in
  users get status 503. Also call `app.use(auth.requireLogin())` before all your routes.
- `auth.members.add(sub)` / `remove(sub)`: tells the hub that the user has or no longer has an account
  in the project (signed with the project key).
