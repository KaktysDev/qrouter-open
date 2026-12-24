# Security policy

## Reporting a vulnerability

Please report it privately through GitHub:
[open a private vulnerability report](https://github.com/KaktysDev/qrouter-open/security/advisories/new)
(the **Security** tab of this repository, then **Report a vulnerability**).

Do not open a public issue, pull request, or discussion for a suspected
vulnerability.

Include, as far as you can:

- the affected component (API route, CLI, SDK, database policy, worker),
- the version or commit,
- steps to reproduce, and what an attacker would gain.

A maintainer will reply in the report thread. Please give us a chance to fix the
problem before you publish details.

## Scope

- The code in this repository.
- The `qrouter.app` package on npm.
- The hosted service at qrouter.app.

## Testing rules

- Prefer the [local demo](README.md#quickstart-no-accounts-no-keys) or your own
  deployment.
- On the hosted service, use only your own account and data. Do not access or
  change anyone else's, do not degrade the service, and do not cause spend with
  payment or compute providers.
- Never include real credentials or personal data in a report.

## Supported versions

Fixes are made on the `main` branch. Older commits and forks are not patched.
