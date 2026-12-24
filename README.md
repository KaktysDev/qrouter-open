# QRouter

QRouter is an open source router for quantum programs. Send an OpenQASM 2 or 3
circuit once: QRouter analyzes it, picks a machine or a simulator, shows the price
before anything runs, compiles for the target, and returns counts in one format.
Use it from a terminal, the HTTP API, the TypeScript or Python SDK, or the web
console.

This repository holds all of those, plus the Quantum Compute Index. A hosted
instance runs at [qrouter.app](https://qrouter.app).

## What is here

- **Routing.** Balanced, cost, speed, or quality selection over a catalog of
  machines and simulators, or pin a target yourself. Automatic routing stays on
  simulators unless you ask for hardware.
- **Your own provider keys.** Save an IonQ or IBM Quantum key to your workspace
  and your jobs run on your account. The provider bills you directly.
- **CLI.** `npx qrouter.app`. See [cli/README.md](cli/README.md).
- **HTTP API.** `/api/v1` jobs, and `/api/v2` circuits and execution groups. See
  the [API docs](https://qrouter.app/docs) and
  [public/openapi.json](public/openapi.json).
- **SDKs.** TypeScript and Python, installed from this repository. See
  [sdk/README.md](sdk/README.md).
- **Quantum Compute Index (QCI).** A daily index of what quantum computing costs,
  adjusted for how good the machines are: a public page at `/qci` (or on its own
  `qci.` subdomain), free [data](#open-index-data), and the
  [method](docs/QCI-METHODOLOGY.md) and code here. It is a research measure and
  does not price or route jobs.

A machine in the catalog is not necessarily runnable. It needs a provider
integration and a key, yours or the deployment's. A completed job does not show
that an algorithm is correct or that there is a quantum advantage.

## Quickstart (no accounts, no keys)

You need Node 20. The local demo runs the built-in simulator and keeps data in
memory.

```bash
git clone https://github.com/KaktysDev/qrouter-open.git
cd qrouter-open
npm ci
QROUTER_DEMO_MODE=true QROUTER_DEV_AUTH_BYPASS=true npm run dev -- -H 127.0.0.1
```

In a second terminal, run the example circuit with the CLI:

```bash
node cli/bin/qrouter.mjs run examples/bell.qasm \
  --base-url http://127.0.0.1:3000 --key qci_test_local_development --yes
```

or call the API directly:

```bash
curl http://127.0.0.1:3000/api/v1/jobs \
  -H "Authorization: Bearer qci_test_local_development" \
  -H "Content-Type: application/json" \
  -d '{"circuit":"OPENQASM 2.0; include \"qelib1.inc\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;","shots":1024}'
```

The console is at <http://127.0.0.1:3000/dashboard>. Demo mode has no
authentication, so keep it on your own machine. It is ignored when
`NODE_ENV=production`.

## Run on real hardware with your own key

On a deployment with accounts (the hosted one, or [your own](docs/SELF-HOSTING.md)):

```bash
npx qrouter.app keys add ionq
npx qrouter.app keys add ibm --crn "crn:v1:..."
npx qrouter.app keys list
```

The `keys` commands need version 0.2.0 or later of the command line. From a clone
of this repository, `node cli/bin/qrouter.mjs` works in place of `npx qrouter.app`.

or use **Providers** in the console. A key is verified with the provider, stored
encrypted, and never shown again. The provider bills your account for these runs
and QRouter adds no charge. Because there is no QRouter estimate for them, a
spending ceiling cannot be enforced, so set limits with your provider.

The hosted service's own hardware accounts are switched off.

The provider adapters are tested against the providers' published interfaces, not
yet against real accounts. Run a small job first and check it in your provider's
console.

## Use the hosted service

```bash
npx qrouter.app
```

Access is approved by hand for now: [request it](https://qrouter.app/signin),
create an API key in the console, then follow
[docs/TRY-THE-API.md](docs/TRY-THE-API.md). `qrouter.app` on npm is the CLI. The
SDKs are **not** on npm or PyPI, so
[install them from this repository](sdk/README.md#install).

## Open index data

No account or key is needed.

```bash
curl https://qrouter.app/api/qci                 # current point and history, JSON
curl https://qrouter.app/api/qci?format=csv      # history, CSV
```

The data is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):
credit it as "Quantum Compute Index by QRouter". The code is MIT licensed. A point
is marked `provisional` when less than 60% of the basket, weighted by price, can be
compared with the point before it.

To recompute the published figures from the public data alone:

```bash
QCI_SOURCE=https://qrouter.app/api/qci npx vitest run tests/qci-reproduce.test.ts
```

## Directory map

| Path | Contents |
| --- | --- |
| `src/app/` | Next.js site, web console, and API routes |
| `public/home/` | The home page |
| `src/lib/qrouter/` | Circuit analysis, routing, quoting, compilation, execution |
| `src/lib/providers/` | Provider adapters for the index |
| `src/lib/qci/v2/` | Quantum Compute Index engine |
| `src/extensions/` | Empty hooks a private deployment can add to |
| `cli/` | Terminal client (npm package `qrouter.app`) |
| `sdk/` | TypeScript and Python SDKs |
| `services/simulator/` | [Qiskit Aer simulator and compiler worker](services/simulator/README.md) |
| `supabase/` | Database schema, policies, and migrations |
| `tests/` | Vitest suite |
| `docs/` | Self-hosting, API guide, index methodology |
| `examples/` | Sample circuit |

## Self-hosting

See [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) for the database, keys,
schedulers, and what each optional service adds.

## What is not here

Operating the hosted service (approving accounts, the support inbox) and
[QRouter Agency](https://qrouter.app/#agency), a closed pilot that helps
companies test whether quantum methods fit their software, live in a private
repository. Nothing in this repository depends on them.

## Tests

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

None of these need real credentials. CI also builds the TypeScript SDK and runs
the simulator tests ([workflow](.github/workflows/ci.yml)).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as
described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). Third-party names, logos, and images are not covered by that
grant; see [NOTICE](NOTICE).
