# Connecting a project to the account hub

How a `pepelke.com` project (for example `rozliczka.pepelke.com`) lets people log in with their
`pepelke.com` account. The hub (`konto.pepelke.com`) is a standard OpenID Connect provider, so any
certified OIDC client library works. For Express 5 apps there is `packages/auth-client`.

An app that needs no account can be listed too: see [Apps without login](#apps-without-login).

## What the project gets

After login the project gets an ID token signed by the hub with:

| claim | scope | meaning |
|---|---|---|
| `sub` | `openid` | the user's id at the hub (a UUID). The same in every project; it never changes. |
| `name`, `given_name`, `picture`, `locale` | `profile` | from Google, refreshed at every login |
| `email`, `email_verified` | `email` | the Google address |

Use `sub` as the key of the local user. Do not use the email address as an id: it can change.

The project keeps its own users, data and session. The hub does not store anything about what the user
does in a project.

## Steps

### 1. Pick an id

Lowercase letters, digits and `-`, for example `rozliczka`. It is the OIDC `client_id` and is part of
the privacy policy link (`#app-<id>`).

### 2. Make a key pair (at the hub)

```sh
node app.js keygen rozliczka     # on the server, in the hub folder
```

It prints two lines:

- `HUB_CLIENT_KEY='{...}'` – the private key. Put it in the project `.env` only. Never commit it, never
  send it in chat or email.
- `{...}` – the public key. It goes into the app file (next step). It is safe to share.

Nothing is saved by `keygen`. If you lose the private key, make a new pair and replace the public key.

### 3. Write the app file

See [`apps/hub/examples/app.example.json`](../apps/hub/examples/app.example.json).

| field | required | meaning |
|---|---|---|
| `id` | yes | from step 1 |
| `name` | yes | shown on the home page and in the privacy policy, at most 100 characters |
| `description` | no | one line on the home page list, for example `Shared expenses` or `Demo game · 18+`, at most 300 characters |
| `url` | yes | the project's start page |
| `icon` | no | a square PNG on the project's own site, 96–1024 pixels and at most 200 KB, for example the 192×192 PWA icon; without it the home page shows the first letter of the name |
| `login` | no | default `true`. `false` for an [app without login](#apps-without-login) |
| `redirect_uris` | yes | `https://<project>/auth/callback` with `auth-client`; exact match, https only |
| `post_logout_redirect_uris` | no, but needed to come back after logout | where the hub sends the user after logout, usually the start page |
| `jwks.keys` | yes | the public key(s) from step 2, up to 5. Keep two while a key is replaced. |
| `scopes` | no | default `openid profile email`; ask only for what the project needs |
| `delete_url` | no, but needed if the project stores user data | see step 6 |
| `privacy` | yes if listed | Polish and English text: what the project stores and why (20–3000 characters each) |
| `listed` | no | default `true`: shown on the home page as an available app |
| `access` | no | who may use a new app: `everyone` (default), `admins` or `selected`; see [Limited access](#limited-access) |

`name` and `description` can be one text for every language, or a text for each language (then both are needed):

```json
"name": "Rozliczka",
"description": { "pl": "Wspólne wydatki", "en": "Shared expenses" }
```

### 4. Register it (at the hub)

```sh
node app.js add rozliczka.json            # first time
node app.js add rozliczka.json --update   # later changes: URLs, keys, privacy text
node app.js list                          # check: "rozliczka  active"
```

`--update` keeps the name, description and `listed`: an administrator changes them at `https://pepelke.com/admin`
(Apps → Edit). To take them from the file too, add `--texts`.

The hub downloads the `icon` when this command runs and keeps a copy for the home page. After the icon of the project
changes, run the command with `--update` again; the hub does not have to be deployed. If the download fails, the
command says so, the rest is saved and the old icon stays. An update of a file without `icon` removes the icon.

The privacy text appears at `https://pepelke.com/prywatnosc#app-rozliczka` at once. Link to it from the
project's own pages.

### 5. Log in from the project

With `auth-client` (Express 5): see [its README](../packages/auth-client/README.md). In short, the project
needs in its `.env`:

```
HUB_CLIENT_KEY='{...}'      # from step 2
AUTH_COOKIE_SECRET=...      # at least 32 random characters
```

and mounts `auth.router()` and `auth.session()`. The README also says how to
install the package.

With another library, use these settings:

- discovery: `https://konto.pepelke.com/.well-known/openid-configuration`
- flow: Authorization Code with PKCE (`S256`); `state` and `nonce` are required
- client authentication: `private_key_jwt` with ES256 (no client secret)
- ID token signature: ES256, keys at `https://konto.pepelke.com/jwks`
- logout: send the user to the `end_session_endpoint` with `id_token_hint` and a registered
  `post_logout_redirect_uri`

### 6. Delete data when the user deletes the account

When a user deletes the account on `pepelke.com`, the hub sends a `POST` to the project's `delete_url`
(every 5 minutes, from the hub cron):

- body: a JWT, `content-type: application/jwt`
- header `typ: account-deletion+jwt`, signed with the hub keys (`https://konto.pepelke.com/jwks`)
- `iss` = `https://konto.pepelke.com`, `aud` = the project id, `sub` = the user to delete, short `exp`,
  a unique `jti`

The project checks the token, deletes or anonymizes the user's data and answers with any 2xx status.
Any other answer is retried with growing waits, 10 times in all; after that the hub logs an error and
the owner gets a cron mail. The account at the hub is removed when every project has confirmed.

With `auth-client` this is `POST /auth/hub/delete-user` and the `onDeleteUser(sub)` callback, so
`delete_url` is `https://<project>/auth/hub/delete-user`.

### 7. Tell the hub who uses the project (optional)

The home page shows "your apps" from the logins it has seen. A project can also say directly that a user
has or no longer has an account there:

```
PUT    https://konto.pepelke.com/api/apps/<id>/members/<sub>
DELETE https://konto.pepelke.com/api/apps/<id>/members/<sub>
```

Authorization: `Bearer <JWT>` signed with the project key (ES256), `iss` = `sub` = the project id,
`aud` = `https://konto.pepelke.com/api`, at most 60 seconds of life, a unique `jti`. With `auth-client`:
`auth.members.add(sub)` and `auth.members.remove(sub)`.

## Limited access

An app with login can be open to everyone, only to administrators, or to selected people. An administrator
sets this at `https://pepelke.com/admin` (Apps → Edit) and picks the people there: users who have
logged in before, or email addresses that get access at their first login (within 90 days).

- The hub refuses the login of everybody else, also with single sign-on, and shows "No access to this app".
- The home page and the privacy policy show the app only to people who may use it.
- `access` in the app file is only a starting value. `--update` without it keeps the choice from the panel.

Hiding the app does not protect its address, so the project must do two things:

1. Require a login on **every** page and API call: `app.use(auth.requireLogin())` after `auth.session()`.
2. Ask the hub if the user still has access. With `auth-client` set `accessCheck: true`: the session ends about a
   minute after the access was taken away. Without it a person keeps access until their session in the project ends.

With another library, ask on requests of logged in users and keep a "yes" for about a minute:

```
GET https://konto.pepelke.com/api/apps/<id>/members/<sub>/access      →  {"access": true}
```

The authorization is the same as in step 7. The answer is `false` also for blocked and deleted users.

A complete small example is `apps/demo` in this repository.

## Apps without login

Some apps work without the `pepelke.com` account, for example a set of static files. The hub only lists
them, so skip steps 2 and 5–7 and write a shorter app file with `"login": false`:

```json
{
  "id": "pdf",
  "name": { "pl": "Narzędzia PDF", "en": "PDF tools" },
  "description": { "pl": "Łączenie, dzielenie i konwersja plików PDF", "en": "Merge, split and convert PDF files" },
  "login": false,
  "url": "https://pdf.pepelke.com/",
  "privacy": {
    "pl": "Pliki są przetwarzane w przeglądarce i nie są wysyłane na serwer.",
    "en": "The files are processed in the browser and are not sent to the server."
  }
}
```

- `redirect_uris`, `post_logout_redirect_uris`, `jwks`, `scopes`, `delete_url` and `access` are not allowed: the hub
  cannot limit who opens such an app.
- `privacy` is still required for a listed app. The privacy policy shows it in a separate part for apps
  that do not use the account. Also name the other servers the app loads files from.
- The home page shows the app in its own section, "Apps that need no login", and opens it in a new tab.
  The tile links to the app's part of the privacy policy.
- The hub does not accept logins or members API calls for the app. `node app.js list` shows `no login`
  instead of users and keys.

Register it with `node app.js add pdf.json` as in step 4. `login` can be changed later with `--update`: to
`true` together with the addresses and keys, to `false` only while nobody has logged in to the app.

## Moving a project that had its own Google login

The users keep their data when the project knows the hub id (`sub`) of each of them before the switch. The Google
account id is the same for every Google client, so it connects the accounts safely (an email address does not).

1. Export the users of the project to a file:
   ```json
   [{ "local_id": 7, "google_sub": "1234567890", "email": "ala@example.com", "name": "Ala Kowalska", "locale": "pl" }]
   ```
   `local_id` is the user id in the project; `locale` is `pl` (default) or `en`.
2. Register the project at the hub (step 4), then check and import the file there:
   ```sh
   node app.js import-users rozliczka users.json result.json --dry-run
   node app.js import-users rozliczka users.json result.json
   ```
   Missing accounts are created; people who already have one keep it unchanged. It saves everything or nothing, and
   the same file can be imported again (with another result file).
3. Save the `sub` of each `local_id` from `result.json` in the project, then switch the login to the hub. In `onLogin`
   find the user by `sub`.
4. Delete both files: they have personal data.

## Rules for every project

- The private key and cookie secret stay in `.env` on the server; `.env` is never committed.
- Only `https` URLs; the callback URL must match the registered one exactly.
- Check `iss`, `aud`, `exp` and `nonce` of the ID token (a certified library or `auth-client` does it).
- The session cookie belongs to the project's own host (`__Host-` prefix, no `Domain`).
- Ask for a fresh login (`max_age`) before anything that cannot be undone.
- Things that apply only to one project (age limits, terms of use, game rules) are handled by the project,
  not by the hub.

## Replacing a project key

1. `node app.js keygen <id>` and add the new public key next to the old one in `jwks.keys`.
2. `node app.js add <file> --update`.
3. Put the new private key in the project `.env` and restart the project.
4. Remove the old public key from the file and run `--update` again.
