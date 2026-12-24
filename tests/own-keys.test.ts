import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An in-memory stand-in for the two server-only tables.
const db = vi.hoisted(() => {
  // The catalog reads the deployment's own credentials once, when it loads.
  process.env.IONQ_API_KEY = "platform-key";
  return { credentials: [] as Record<string, unknown>[], access: [] as Record<string, unknown>[], machines: [] as Record<string, unknown>[] };
});
vi.mock("@/lib/supabase/config", () => ({ isSupabaseServiceConfigured: () => true, isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(name: string) {
      const rows = () => (name === "provider_credentials" ? db.credentials : name === "platform_hardware_access" ? db.access : db.machines);
      const filters: Array<[string, unknown]> = [];
      const matching = () => rows().filter((row) => filters.every(([column, value]) => row[column] === value));
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        order: () => query,
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        upsert: async (input: Record<string, unknown> | Record<string, unknown>[]) => {
          rows().push(...[input].flat());
          return { error: null };
        },
        then: (resolve: (value: unknown) => unknown) => resolve({ data: matching(), error: null }),
      };
      return query;
    },
  }),
}));

import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { BackendUnavailableError } from "@/lib/qrouter/availability";
import { configuredBackends } from "@/lib/qrouter/catalog";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { submitToProvider } from "@/lib/qrouter/execution";
import { getIbmJob, ibmApiBase, ibmCounts, listIbmDevices, resetIbmTokenCache, submitIbmJob } from "@/lib/qrouter/hardware/ibm";
import { ionqBitstrings } from "@/lib/qrouter/hardware/ionq";
import { accessFor, backendsForRequest, readOwnKey, saveOwnKey } from "@/lib/qrouter/providerAccess";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import type { Principal } from "@/lib/qrouter/auth";

const BELL = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;\n';
const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const principal = { organizationId: ORG, userId: "user", apiKeyId: null, demo: false, scopes: ["jobs:read", "jobs:write"], environment: "live" } as unknown as Principal;
const find = <T extends { id: string }>(list: T[], id: string) => list.find((item) => item.id === id)!;
const crn = "crn:v1:bluemix:public:quantum-computing:us-east:a/abc:def::";

beforeEach(() => {
  db.credentials.length = 0;
  db.access.length = 0;
  db.machines.length = 0;
  resetIbmTokenCache();
  vi.stubEnv("KEY_ENCRYPTION_SECRET", "test-only-secret-that-is-long-enough-1234");
  // Real machines are only offered by a server that can compile for them.
  vi.stubEnv("QROUTER_COMPILER_URL", "https://compiler.test");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("stored provider keys", () => {
  it("encrypts a key for one workspace only", async () => {
    const sealed = encryptSecret("ionq-secret", "a");
    expect(sealed).not.toContain("ionq-secret");
    expect(decryptSecret(sealed, "a")).toBe("ionq-secret");
    expect(() => decryptSecret(sealed, "b")).toThrow();

    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ionq", apiKey: "ionq-secret-1234", config: {} });
    expect(JSON.stringify(db.credentials)).not.toContain("ionq-secret");
    expect(db.credentials[0]).toMatchObject({ last4: "1234" });
    expect((await readOwnKey(ORG, "ionq"))?.apiKey).toBe("ionq-secret-1234");

    // A row copied onto another workspace is useless there.
    db.credentials.push({ ...db.credentials[0], organization_id: OTHER });
    await expect(readOwnKey(OTHER, "ionq")).rejects.toMatchObject({ type: "provider_key_unreadable" });
  });

  it("registers machines found on an IBM instance", async () => {
    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ibm", apiKey: "ibm-secret-9999",
      config: { crn, devices: [{ name: "ibm_marrakesh", qubits: 156, status: "online" }, { name: "ibm_fez", qubits: 156, status: "online" }] } });
    expect(db.machines.map((row) => row.id)).toEqual(["ibm-marrakesh"]);
  });
});

describe("the encryption secret", () => {
  it("is refused while it is still the public example value", () => {
    const example = readFileSync(".env.local.example", "utf8").match(/^KEY_ENCRYPTION_SECRET=(.+)$/m)![1].trim().replace(/^["']|["']$/g, "");
    vi.stubEnv("KEY_ENCRYPTION_SECRET", example);
    expect(() => encryptSecret("anything")).toThrow(/example value/);
  });
});

describe("who may run where", () => {
  it("keeps real machines locked, key or not, on a server with no compiler", async () => {
    vi.stubEnv("QROUTER_COMPILER_URL", "");
    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ionq", apiKey: "own-key-5555", config: {} });
    const backends = await backendsForRequest(principal, configuredBackends(), "ionq-forte-1");
    expect(find(backends, "ionq-forte-1")).toMatchObject({ available: false, lockReason: expect.stringContaining("compiler service") });
    // The provider's own simulator needs no compiler.
    const simulator = await backendsForRequest(principal, configuredBackends(), "ionq-simulator");
    expect(find(simulator, "ionq-simulator").available).toBe(true);
  });

  it("locks every real machine by default", async () => {
    const backends = await backendsForRequest(principal, configuredBackends(), "ionq-forte-1");
    expect(backends.filter((backend) => backend.available).map((backend) => backend.id)).toEqual(["qci-aer-gpu"]);
    expect(find(backends, "ionq-forte-1").lockReason).toContain("add your own IonQ key");
  });

  it("opens a machine to the workspace's own key only when it is named", async () => {
    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ionq", apiKey: "own-key-5555", config: {} });
    const auto = await backendsForRequest(principal, configuredBackends(), "auto");
    expect(find(auto, "ionq-forte-1").available).toBe(false);
    const named = await backendsForRequest(principal, configuredBackends(), "ionq-forte-1");
    expect(find(named, "ionq-forte-1")).toMatchObject({ available: true, credentialSource: "own", nativePricing: { channel: "own-key", usdPerShot: 0 } });
    expect(find(named, "ibm-fez").available).toBe(false);
  });

  it("opens this deployment's accounts only with both switches on", async () => {
    db.access.push({ organization_id: ORG, enabled: true });
    expect(find(await backendsForRequest(principal, configuredBackends(), "ionq-forte-1"), "ionq-forte-1").available).toBe(false);
    vi.stubEnv("QROUTER_PLATFORM_HARDWARE", "on");
    expect(find(await backendsForRequest(principal, configuredBackends(), "ionq-forte-1"), "ionq-forte-1").available).toBe(true);
    db.access.length = 0;
    expect(find(await backendsForRequest(principal, configuredBackends(), "ionq-forte-1"), "ionq-forte-1").available).toBe(false);
  });

  it("never gives a demo visitor real hardware", async () => {
    vi.stubEnv("QROUTER_PLATFORM_HARDWARE", "on");
    const backends = await backendsForRequest({ ...principal, demo: true }, configuredBackends(), "ionq-forte-1");
    expect(backends.filter((backend) => backend.available).map((backend) => backend.id)).toEqual(["qci-aer-gpu"]);
  });

  it("decides the credential from what was quoted, and fails closed", async () => {
    const forte = find(configuredBackends(), "ionq-forte-1");
    await expect(accessFor(ORG, forte)).rejects.toMatchObject({ type: "hardware_locked" });
    await expect(accessFor(ORG, { ...forte, credentialSource: "own" })).rejects.toMatchObject({ type: "provider_key_missing" });
    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ionq", apiKey: "own-key-5555", config: {} });
    await expect(accessFor(ORG, { ...forte, credentialSource: "own" })).resolves.toEqual({ source: "own", provider: "ionq", apiKey: "own-key-5555" });
  });

  it("refuses to submit without access, or with another provider's key", async () => {
    const analysis = analyzeCircuit(BELL, "openqasm2");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const id of ["ionq-forte-1", "ibm-fez", "aws-sv1", "quandela-mosaiq"]) {
      await expect(submitToProvider(id, analysis, 10, "job")).rejects.toThrow(/locked/);
    }
    await expect(submitToProvider("ibm-fez", analysis, 10, "job", undefined, { access: { source: "own", provider: "ionq", apiKey: "k" } }))
      .rejects.toThrow(/cannot run/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("quotes for runs on your own account", () => {
  const quote = async (maxCost?: number, estimate: number | null = 4.2) => {
    await saveOwnKey({ organizationId: ORG, userId: "user", provider: "ionq", apiKey: "own-key-5555", config: {} });
    const backends = await backendsForRequest(principal, configuredBackends(), "ionq-simulator");
    return prepareExecution({ backends, analysis: analyzeCircuit(BELL, "openqasm2"), shots: 100, target: "ionq-simulator", mode: "balanced",
      constraints: maxCost == null ? {} : { maxCost }, failover: { enabled: true, max_attempts: 3 }, estimateOwnCost: async () => estimate });
  };

  it("charges nothing here, sends once, and records the provider's estimate", async () => {
    const prepared = await quote();
    expect(prepared.quote).toMatchObject({ providerCost: 0, transpilerFee: 0, platformFee: 0, total: 0,
      rateSnapshot: { billedBy: "your provider account", providerEstimateUsd: 4.2 } });
    expect(prepared.decision.maxAttempts).toBe(1);
  });

  it("holds a cost limit against the provider's estimate", async () => {
    await expect(quote(5)).resolves.toBeTruthy();
    await expect(quote(1)).rejects.toBeInstanceOf(BackendUnavailableError);
    await expect(quote(100, null)).rejects.toBeInstanceOf(BackendUnavailableError);
  });
});

describe("IBM client", () => {
  it("sends European instances to IBM's European host and nothing anywhere else", () => {
    const region = (name: string) => `crn:v1:bluemix:public:quantum-computing:${name}:a/abc:def::`;
    expect(ibmApiBase(region("eu-de"))).toBe("https://eu-de.quantum.cloud.ibm.com/api/v1");
    for (const name of ["us-east", "evil.example.com", "", "eu-de.evil.example.com"]) {
      expect(ibmApiBase(region(name))).toBe("https://quantum.cloud.ibm.com/api/v1");
    }
  });

  const credential = { apiKey: "ibm-secret", crn };

  it("uses the current API, with the instance and version headers", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ devices: [{ name: "ibm_fez", qubits: 156, status: { name: "online" } }, { name: "../x", qubits: 1 }] }))
      .mockResolvedValueOnce(Response.json({ id: "job-1" }));
    vi.stubGlobal("fetch", fetcher);
    await expect(listIbmDevices(credential)).resolves.toEqual([{ name: "ibm_fez", qubits: 156, status: "online" }]);
    await expect(submitIbmJob(credential, { machine: "ibm_fez", qasm3: "OPENQASM 3.0;", shots: 16 })).resolves.toBe("job-1");
    const [url, init] = fetcher.mock.calls[2];
    expect(url).toBe("https://quantum.cloud.ibm.com/api/v1/jobs");
    expect(init.headers).toMatchObject({ authorization: "Bearer token-1", "Service-CRN": crn, "IBM-API-Version": "2026-04-15" });
    expect(JSON.parse(init.body)).toEqual({ program_id: "sampler", backend: "ibm_fez", params: { pubs: [["OPENQASM 3.0;", null, 16]], version: 2 } });
    // The token is reused, so the key is sent to IBM's sign-in only once.
    expect(fetcher.mock.calls.filter(([address]) => String(address).includes("iam.cloud.ibm.com"))).toHaveLength(1);
  });

  it("turns samples into counts with qubit 0 on the right", async () => {
    expect(ibmCounts({ c: { samples: ["0x1", "0x1", "0x2"], num_bits: 2 } }, [{ name: "c", width: 2 }]).counts).toEqual({ "01": 2, "10": 1 });
    expect(ibmCounts({ b: { samples: ["0x1"] }, a: { samples: ["0x0"] } }, [{ name: "a", width: 1 }, { name: "b", width: 2 }]).counts)
      .toEqual({ "01 0": 1 });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "t" }))
      .mockResolvedValueOnce(Response.json({ state: { status: "Completed" } }))
      .mockResolvedValueOnce(Response.json({ results: [{ data: { c: { samples: ["0x3", "0x0"], num_bits: 2 } } }] })));
    await expect(getIbmJob(credential, "job-1", [{ name: "c", width: 2 }])).resolves.toMatchObject({
      status: "completed", result: { counts: { "11": 1, "00": 1 }, shots: 2, metadata: { bit_order: "q0_right" } },
    });
  });
});

describe("IonQ results", () => {
  it("reads integer keys as qubit i = bit 2^i", () => {
    expect(ionqBitstrings({ "1": 0.5, "4": 0.5 }, 3)).toEqual({ "001": 0.5, "100": 0.5 });
    expect(() => ionqBitstrings({ x: 1 }, 1)).toThrow();
  });
});
