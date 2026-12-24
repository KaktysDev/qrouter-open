# QRouter SDKs

TypeScript ([`typescript/`](typescript/)) and Python ([`python/`](python/)) clients for the QRouter API. Both ship `QRouter` for `/api/v1` jobs and `QRouterV2` for `/api/v2` circuits and execution groups. Use your existing workspace key; the clients do not persist credentials. MIT licensed.

## Install

The SDKs are **not published to npm or PyPI**. Install them from this repository, and do not install a package called `@qrouter/sdk` or `qrouter` from a public registry: it is not this project.

TypeScript (Node 20 or newer). Build once, then add the folder to your project:

```bash
git clone https://github.com/KaktysDev/qrouter-open.git
cd qrouter-open/sdk/typescript
npm install
npm run build

cd /path/to/your/project
npm install /path/to/qrouter-open/sdk/typescript
```

Python (3.9 or newer), straight from GitHub:

```bash
pip install "git+https://github.com/KaktysDev/qrouter-open.git#subdirectory=sdk/python"
```

or from a clone:

```bash
pip install ./sdk/python
```

## Run a circuit

Both constructors take the key first and default to `https://qrouter.app`. Pass another base URL as the second argument (`base_url=` in Python). Against a [local demo server](../README.md#quickstart-no-accounts-no-keys), use `http://127.0.0.1:3000` with the key `qci_test_local_development`.

```ts
import { readFile } from "node:fs/promises";
import { QRouter } from "@qrouter/sdk";

const qrouter = new QRouter(process.env.QROUTER_API_KEY!);
const job = await qrouter.jobs.create({ circuit: await readFile("bell.qasm", "utf8"), shots: 1024 });
const done = await qrouter.jobs.wait(job.id);
console.log(await qrouter.jobs.result(done.id));
```

```python
import os
from qrouter import QRouter

with QRouter(os.environ["QROUTER_API_KEY"]) as qrouter:
    with open("bell.qasm") as source:
        job = qrouter.create_job(source.read(), shots=1024)
    done = qrouter.wait(job["id"])
    print(qrouter.get_result(done["id"]))
```
