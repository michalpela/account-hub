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
- `apps/home` – the home page, a client of the hub like any project,
- `packages/auth-client` – login with the hub for projects (Express), see its README,
- `packages/db`, `packages/i18n`, `packages/web` – database, translations (Polish, English), shared page parts.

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
npm run app -- list
```

On the server the same commands are `node app.js ...` in the hub folder.

A listed app (`"listed": true`, the default) must have a `privacy` text in Polish and English that says what
the app stores and why. The privacy policy at `pepelke.com/prywatnosc` shows it in a section with the id
`app-<id>`, so a project can link to `https://pepelke.com/prywatnosc#app-rozliczka`. Changing the text with
`--update` also moves the policy date.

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
