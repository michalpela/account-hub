# account-hub

Wspólne konto dla projektów `pepelke.com`: jedno logowanie przez Google, a projekty dostają potwierdzoną
tożsamość przez OpenID Connect. Każdy projekt trzyma własne dane i własną sesję.

- `konto.pepelke.com` – dostawca OpenID Connect (logowanie Google, tokeny, klucze publiczne),
- `pepelke.com` – strona główna: Twoje aplikacje, dostępne aplikacje, ustawienia i usunięcie konta.

Stan: w budowie.

## Praca lokalna

Wymagane: Node 24 (`.node-version`, np. przez fnm) i Docker.

```sh
npm install
npm run db:up      # MariaDB 10.11 na 127.0.0.1:3307 (baza deweloperska i account_hub_test)
cp .env.example .env
npm run check      # lint, typy, testy
```

Testy czyszczą bazę `account_hub_test`. Nazwa bazy testowej musi kończyć się na `_test`.

## Bezpieczeństwo

Zobacz [SECURITY.md](SECURITY.md).
