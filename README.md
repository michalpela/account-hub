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
```

`npm run build` puts the files for the hosting into `dist/hub` (`server.js`, `migrate.js`, `.env.example`).

The tests wipe the `account_hub_test` database. The test database name must end with `_test`.

## Adding a project

A project (an OIDC client) logs in to the hub with its own key pair; the hub keeps only the public key.

```sh
npm run app -- keygen rozliczka        # prints the private key for the project .env and the public key
npm run app -- add rozliczka.json      # see apps/hub/examples/app.example.json
npm run app -- add rozliczka.json --update   # change settings, add or remove a key
npm run app -- list
```

On the server the same commands are `node app.js ...` in the hub folder.

## Security

See [SECURITY.md](SECURITY.md).
