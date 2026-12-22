# Security

## Reporting a vulnerability

Please do not report vulnerabilities in public issues.
Use a private report instead: **Security → Report a vulnerability** in this repository.

Describe what the problem affects, how to reproduce it and what the impact could be.
You will get an answer within 7 days. After the fix we describe the problem publicly and thank you, if you wish.

## Scope

- the OpenID Connect provider (`konto.pepelke.com`),
- the home page and account settings (`pepelke.com`),
- the `auth-client` library used by the projects.

## Rules in the code

- The repository holds no secrets: keys and passwords live only in `.env` files on the servers.
- Security does not depend on the code being hidden.
