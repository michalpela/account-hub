# Bezpieczeństwo

## Zgłaszanie podatności

Nie zgłaszaj podatności w publicznych zgłoszeniach (Issues).
Użyj prywatnego zgłoszenia: zakładka **Security → Report a vulnerability** w tym repozytorium.

Opisz, czego dotyczy problem, jak go odtworzyć i jakie może mieć skutki.
Odpowiedź w ciągu 7 dni. Po naprawie opiszemy problem publicznie, z podziękowaniem, jeśli sobie tego życzysz.

## Zakres

- dostawca OpenID Connect (`konto.pepelke.com`),
- strona główna i ustawienia konta (`pepelke.com`),
- biblioteka `auth-client` używana przez projekty.

## Zasady w kodzie

- W repozytorium nie ma żadnych sekretów: klucze i hasła są tylko w plikach `.env` na serwerach.
- Bezpieczeństwo nie zależy od ukrycia kodu.
