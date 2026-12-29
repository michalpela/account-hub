# account-hub

A shared account for the `pepelke.com` projects: one Google login, and the projects get a verified
identity through OpenID Connect. Each project keeps its own data and its own session.

- `konto.pepelke.com` – the OpenID Connect provider (Google login, tokens, public keys),
- `pepelke.com` – the home page: your apps, available apps, settings and account deletion.

Status: work in progress.

## Local development

Requirements: Node 26 (`.node-version`, for example with fnm) and Docker.

```sh
npm install
npm run db:up      # MariaDB 10.11 on 127.0.0.1:3307 (development database and account_hub_test)
cp .env.example .env
npm run keys:generate >> .env   # hub signing and cookie keys (local only)
# add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET of the local Google client to .env
npm run db:migrate
npm run check      # lint, types, tests
npm run dev:hub    # hub on http://localhost:3000
npm run dev:home   # home page on http://localhost:3001 (needs the HOME_* settings, see apps/home/.env.example)
```

The code:

- `apps/hub` – the OpenID Connect provider,
- `apps/home` – the home page and the administrator panel, a client of the hub like any project,
- `apps/demo` – a test page with limited access, only for local development (never built or deployed),
- `packages/auth-client` – login with the hub for projects (Express), see its README,
- `packages/db`, `packages/i18n`, `packages/web` – database, translations (Polish, English), shared page parts.

`npm run auth-client:pack` makes the package of `auth-client` that projects install; see its
[README](packages/auth-client/README.md).

`npm run build` puts the files for the hosting into `dist/hub` (`server.js`, `migrate.js`, `app.js`, `keys.js`, `cron.js`)
and `dist/home` (`server.js`), each with a `.env.example` and the `assets` folder (logo and icons).

The tests wipe the `account_hub_test` database. The test database name must end with `_test`.

## Adding a project

A project (an OIDC client) logs in to the hub with its own key pair; the hub keeps only the public key.
The full guide for project authors: [docs/connecting-a-project.md](docs/connecting-a-project.md).

```sh
npm run app -- keygen rozliczka        # prints the private key for the project .env and the public key
npm run app -- add rozliczka.json      # see apps/hub/examples/app.example.json
npm run app -- add rozliczka.json --update   # change settings, add or remove a key
npm run app -- add rozliczka.json --update --texts   # also the name, description and "listed"
npm run app -- list
```

`--update` keeps the name, description and `listed`, because they can be changed in the administrator panel.

On the server the same commands are `node app.js ...` in the hub folder.

An app that works without the account has `"login": false` in its file and no keys or addresses for the login; see
[Apps without login](docs/connecting-a-project.md#apps-without-login).

A listed app (`"listed": true`, the default) must have a `privacy` text in Polish and English that says what
the app stores and why. The privacy policy at `pepelke.com/prywatnosc` shows it in a section with the id
`app-<id>`, so a project can link to `https://pepelke.com/prywatnosc#app-rozliczka`. Changing the text with
`--update` also moves the policy date.

## Administrators and limited access

An administrator has a panel at `pepelke.com/admin`: the name and description of each app and whether the home
page shows it, who may use which app (everyone, only administrators,
selected people), invites by email address, and blocking users. It asks for a new Google login after 30 minutes, and
every change is written to the audit log. Keys, app and login addresses, privacy texts and the administrator role can be changed only
on the command line, so a stolen session cannot change them:

```sh
npm run app -- admin add ala@example.com      # the person must have logged in before
npm run app -- admin remove ala@example.com
npm run app -- admin list
```

To try it locally:

```sh
npm run db:migrate
npm run demo:setup   # registers the test page, for administrators only; adds its key to .env
npm run dev:hub      # each of these in its own terminal
npm run dev:home
npm run dev:demo     # http://localhost:3002
```

What a project with limited access must do: [Limited access](docs/connecting-a-project.md#limited-access).

## Deploying

`npm run deploy` builds both apps and sends them to the server over SSH. It runs only from a clean `main`
that equals `origin/main` and passed CI. On the server `scripts/server/deploy.sh`:

1. checks the bundle (only files under `hub/` and `home/`, no links, no `.env`),
2. runs the migrations with the new `migrate.js` (nothing is installed if they fail),
3. replaces the hub files, keeping a copy, restarts the hub and waits until `/health` shows the new build,
4. does the same for the home page.

If an app does not come up with the new build, its old files are put back. `.env`, `tmp/` and logs in the
app folders are never touched. `npm run deploy -- rollback` puts back the files from before the last deploy
(migrations stay, so they must keep working with the previous code).

One-time setup:

1. Make a key for deploys only, for example `ssh-keygen -t ed25519 -f ~/.ssh/pepelke_deploy` (with a passphrase).
2. On the server, copy `scripts/server/deploy.sh` to `~/bin/pepelke-deploy` (`chmod 700`) and write
   `~/.config/pepelke-deploy.env` (`chmod 600`):
   ```sh
   HUB_DIR=/path/to/hub/app
   HOME_DIR=/path/to/home/app
   HUB_NODE=/path/to/nodevenv/.../bin/node     # `which node` in the hub's Node environment
   HUB_HEALTH=https://konto.pepelke.com/health
   HOME_HEALTH=https://pepelke.com/health
   ```
3. Add the public key to `~/.ssh/authorized_keys` on the server with a forced command, so the key can run
   nothing but the deploy script:
   ```
   command="/path/to/home/bin/pepelke-deploy",restrict ssh-ed25519 AAAA... pepelke-deploy
   ```
4. In the local `.env`: `DEPLOY_SSH=user@host`, `DEPLOY_SSH_PORT`, `DEPLOY_SSH_KEY=<path to the private key>`.

The server script is not updated by a deploy; copy it again by hand when it changes.

## Deleting an account

A user deletes the account in the settings of the home page, after a fresh Google login (at most 10 minutes
old). The account is blocked at once and every session ends. Then `cron.js` (run every 5 minutes on the server)
sends each project that has a `delete_url` a signed request, retries with growing waits and gives up after
10 attempts with an error in the log. The user row is deleted when no request is left. The same job removes
expired data and audit entries older than 90 days.

```sh
*/5 * * * * cd /path/to/hub && node cron.js
```

## Security

See [SECURITY.md](SECURITY.md).
