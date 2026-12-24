# Contributing to QRouter

Thanks for helping. Bug reports, fixes, provider adapters, dialect coverage, and
documentation are all welcome. For a larger change, open an issue first so the
approach can be agreed before you write it.

Vulnerabilities go through [SECURITY.md](SECURITY.md), not the issue tracker.

## Set up

You need Node 20. You do not need any account or credential.

```bash
git clone https://github.com/KaktysDev/qrouter-open.git
cd qrouter-open
npm ci
QROUTER_DEMO_MODE=true QROUTER_DEV_AUTH_BYPASS=true npm run dev -- -H 127.0.0.1
```

This runs the console and API on <http://127.0.0.1:3000> with the built-in
simulator and in-memory data. The API accepts the key
`qci_test_local_development`. See the
[quickstart](README.md#quickstart-no-accounts-no-keys) for example requests, and
[Self-hosting](docs/SELF-HOSTING.md) to work against real services.

## Check your change

```bash
npm run lint
npm run typecheck
npm test
```

CI also runs these, depending on what you touched:

```bash
# TypeScript SDK
npm --prefix sdk/typescript run build

# Simulator worker (Python 3.11)
pip install -r services/simulator/requirements-ci.txt
PYTHONPATH=services/simulator python -m unittest discover -s services/simulator -p 'test_*.py' -v

# Production build
npm run build
```

## Pull requests

- Keep each pull request to one change.
- Add or update tests under `tests/` for any change in behaviour. Vitest picks up
  `tests/**/*.test.ts`.
- Follow the style of the code around your change.
- For a database change, add a migration under `supabase/migrations/` and update
  the matching schema file. See
  [the migrations notes](supabase/migrations/README.md).
- Keep `public/openapi.json`, the docs page, and the SDKs in step with API
  changes.
- Do not commit secrets, `.env` files, personal data, or generated output.
- Do not claim a provider works unless you ran it against that provider, and say
  so if you could not.

By contributing you agree that your work is licensed under the
[MIT License](LICENSE).

## Conduct

Everyone taking part is expected to follow the
[code of conduct](CODE_OF_CONDUCT.md).
