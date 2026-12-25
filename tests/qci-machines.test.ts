import { afterEach, describe, expect, it, vi } from "vitest";

const SECRETS = { ibm: JSON.stringify({ apiKey: "ibm-secret-key-value", crn: "crn:v1:bluemix:public:quantum-computing:us-east:a/secret-account:secret-instance::" }) };

const tables: Record<string, unknown> = {
  qci_index_points: [{ point: { devices: [{ provider: "IonQ", device: "Forte-1" }, { provider: "IBM", device: "ibm_fez" }, { provider: "AQT", device: "IBEX-Q1" }] } }],
  qci_observations: [
    { index_date: new Date().toISOString().slice(0, 10), provider: "IBM", device: "ibm_fez", qubits: 156, two_qubit_error: 0.003, qubits_tier: "primary", error_tier: "primary", error_source: "provider.ibm.calibration", error_basis: null },
    { index_date: new Date().toISOString().slice(0, 10), provider: "AQT", device: "IBEX-Q1", qubits: 12, two_qubit_error: 0.01, qubits_tier: "primary", error_tier: "assumed", error_source: "provider.braket.calibration", error_basis: null },
  ],
  provider_keys: [{ provider: "ibm", encrypted_key: "sealed-ibm" }],
};
const query = (table: string) => {
  const result = Promise.resolve({ data: tables[table], error: null });
  const chain: Record<string, unknown> = { then: result.then.bind(result) };
  for (const step of ["select", "order", "limit", "gte", "eq"]) chain[step] = () => chain;
  return chain;
};

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock("@/lib/supabase/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/crypto", () => ({ decryptSecret: () => SECRETS.ibm }));
vi.mock("@/lib/providers/ibm", async (original) => ({ ...(await original<object>()), getIbmIamToken: async () => "iam-bearer-secret" }));
vi.mock("@/lib/security/log", () => ({ logRedactedError: () => {} }));

import { assemble, figuresFor, machineKey, readBraketDevice, readIbm, readIonq, reportedSpecs } from "@/lib/qci/machines";
import { accuracyText, queueRank, queueText } from "@/lib/qci/figures";
import { braketAccuracy } from "@/lib/providers/calibration";

const today = new Date().toISOString().slice(0, 10);

describe("reading what each maker reports", () => {
  it("reads IonQ's queue time as milliseconds and drops retired machines", () => {
    const found = readIonq([
      { backend: "qpu.forte-1", status: "available", average_queue_time: 108_096_253, qubits: 36 },
      { backend: "qpu.aria-1", status: "retired", average_queue_time: 0, qubits: 25 },
      { backend: "simulator", status: "available", qubits: 29 },
    ]);
    expect([...found.keys()]).toEqual([machineKey("IonQ", "Forte-1")]);
    expect(found.get("ionq|forte1")?.queue?.seconds).toBeCloseTo(108_096.253);
  });

  it("prefers IBM's wait estimate and falls back to the job count", () => {
    const found = readIbm({
      devices: [
        { name: "ibm_fez", status: { name: "online" }, queue_length: 40, wait_time_seconds: { p50: 900, average: 1200 }, qubits: 156, performance_metrics: { two_q_error_median: { value: 0.0025, unit: "" } } },
        { name: "ibm_kingston", status: { name: "online" }, queue_length: 0, wait_time_seconds: null, performance_metrics: { two_q_error_median: { value: 1, unit: "" } } },
        { name: "ibm_marrakesh", status: { name: "paused" }, queue_length: 3 },
      ],
    });
    expect(found.get("ibm|ibmfez")?.queue).toEqual({ seconds: 900 });
    expect(found.get("ibm|ibmfez")?.accuracy).toBeCloseTo(0.9975);
    expect(found.get("ibm|ibmkingston")?.accuracy).toBeNull();
    expect(found.get("ibm|ibmkingston")?.queue).toEqual({ jobs: 0 });
    expect(found.get("ibm|ibmmarrakesh")?.state).toBe("paused");
  });

  it("adds AWS's normal and priority task queues and never calls them a time", () => {
    const status = readBraketDevice({
      deviceStatus: "ONLINE",
      deviceQueueInfo: [
        { queue: "QUANTUM_TASKS_QUEUE", queueSize: "12" },
        { queue: "QUANTUM_TASKS_QUEUE", queueSize: ">4000" },
        { queue: "QUANTUM_TASKS_QUEUE", queueSize: "3 (1 prioritized job(s) running)" },
        { queue: "JOBS_QUEUE", queueSize: "7" },
      ],
      deviceCapabilities: JSON.stringify({ paradigm: { qubitCount: 54 } }),
    });
    expect(status).toEqual({ state: "online", queue: { jobs: 4015, atLeast: true }, qubits: 54, accuracy: null });
    expect(readBraketDevice({ deviceStatus: "PAUSED" })).toEqual({ state: "paused", queue: null, qubits: null, accuracy: null });
  });

  it("publishes only figures a maker actually reported", () => {
    const specs = reportedSpecs(tables.qci_observations as Parameters<typeof reportedSpecs>[0], today);
    expect(specs.get("aqt|ibexq1")).toEqual({ qubits: 12, accuracy: null });
    const [machine] = assemble([{ provider: "QuEra", device: "Aquila" }], specs, []);
    expect(machine).toEqual({ provider: "QuEra", device: "Aquila", qubits: null, accuracy: null, state: null, queue: null });
  });

  it("takes the middle CZ pair from AWS calibration data, not the best one, and only while it is fresh", () => {
    const pair = (cz: number) => ({ twoQubitGateFidelity: [{ gateName: "cz", fidelity: cz }, { gateName: "Two_Qubit_Clifford", fidelity: 0.5 }] });
    const dated = { service: { updatedAt: `${today}T02:00:00+00:00` } };
    expect(braketAccuracy({ ...dated, standardized: { twoQubitProperties: { "1-2": pair(0.999), "2-3": pair(0.98), "3-4": pair(0.99) } } }, today)).toBe(0.99);
    expect(braketAccuracy({ standardized: { updatedAt: `${today}T00:00:00+00:00`, twoQubitGateFidelity: [{ fidelity: 0.988 }] } }, today)).toBe(0.988);
    expect(braketAccuracy({ provider: { properties: { updated_at: today, mean_two_qubit_gate_fidelity: { value: 98.7 } } } }, today)).toBeCloseTo(0.987);
    expect(braketAccuracy({ standardized: { updatedAt: "2000-01-01", twoQubitGateFidelity: [{ fidelity: 0.97 }] } }, today)).toBeNull();
    expect(braketAccuracy({ standardized: { twoQubitGateFidelity: [{ fidelity: 0.97 }] } }, today)).toBeNull();
  });

  it("drops an accuracy that is old or is a best pair rather than a typical one", () => {
    const row = { provider: "IQM", device: "Garnet", qubits: 20, two_qubit_error: 0.002, qubits_tier: "primary", error_tier: "primary" };
    const best = reportedSpecs([{ ...row, index_date: today, error_source: "provider.iqm.calibration", error_basis: null }], today);
    const stale = reportedSpecs([{ ...row, index_date: "2000-01-01", error_source: "provider.braket.calibration", error_basis: null }], today);
    expect(best.get("iqm|garnet")).toEqual({ qubits: 20, accuracy: null });
    expect(stale.get("iqm|garnet")).toEqual({ qubits: 20, accuracy: null });
    const typical = reportedSpecs([{ ...row, index_date: today, error_source: "provider.iqm.calibration", error_basis: "median" }], today);
    expect(typical.get("iqm|garnet")?.accuracy).toBeCloseTo(0.998);
  });

  it("uses a source that says the machine is up over one that says it is down", () => {
    const down = new Map([["ionq|forte1", { state: "offline" as const, queue: null, qubits: 36 }]]);
    const up = new Map([["ionq|forte1", { state: "online" as const, queue: { jobs: 4 }, qubits: 36 }]]);
    const [machine] = assemble([{ provider: "IonQ", device: "Forte-1" }], new Map(), [down, up]);
    expect(machine).toMatchObject({ state: "online", queue: { jobs: 4 } });
  });
});

describe("the public machines endpoint", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("returns only the listed fields, never a credential or an upstream message, and caches the answer", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("ionq.co")) return new Response("secret upstream detail", { status: 500 });
      return Response.json({ devices: [{ name: "ibm_fez", status: { name: "online" }, queue_length: 2, qubits: 156, internal_note: "secret-account" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await import("@/app/api/qci/machines/route");

    const response = await GET();
    const text = await response.text();
    expect(response.headers.get("cache-control")).toContain("s-maxage=300");
    expect(text).not.toMatch(/secret|crn:|sealed-/);
    const body = JSON.parse(text) as { machines: Array<Record<string, unknown>> };
    expect(body.machines).toHaveLength(3);
    for (const m of body.machines) expect(Object.keys(m).sort()).toEqual(["accuracy", "device", "provider", "qubits", "queue", "state"]);
    expect(body.machines[1]).toMatchObject({ device: "ibm_fez", qubits: 156, accuracy: 0.997, state: "online", queue: { jobs: 2 } });

    const calls = fetchMock.mock.calls.length;
    await GET();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("the Providers page shows reported figures or a dash", () => {
  const machine = { provider: "IBM", device: "ibm_fez", qubits: 156, accuracy: null, state: "online" as const, queue: { jobs: 2197, atLeast: true as const } };

  it("matches a catalog target to the machine by device name", () => {
    const figures = figuresFor(
      [
        { id: "ibm-fez", kind: "qpu", backendName: "ibm_fez" },
        { id: "ionq-simulator", kind: "simulator", backendName: "simulator" },
        { id: "xanadu-borealis", kind: "qpu" },
      ],
      [machine],
    );
    expect(Object.keys(figures)).toEqual(["ibm-fez"]);
    expect(queueText(figures["ibm-fez"])).toBe("2,197+ jobs");
    expect(accuracyText(figures["ibm-fez"])).toBe("—");
  });

  it("never fills in a figure nobody reported", () => {
    expect(queueText(undefined)).toBe("—");
    expect(accuracyText(undefined)).toBe("—");
    expect(queueText({ state: "offline", queue: null, accuracy: null })).toBe("Offline");
    expect(queueText({ state: "online", queue: { seconds: 86_448 }, accuracy: 0.9861 })).toBe("24 h");
    expect(queueRank(undefined)).toBe(Infinity);
    expect(queueRank({ state: "online", queue: { jobs: 0 }, accuracy: null })).toBe(0);
  });

  it("orders by what can be compared, with paused machines after working ones", () => {
    const at = (state: "online" | "paused", queue: { seconds?: number; jobs?: number }) => ({ state, queue, accuracy: null });
    const sorted = [at("paused", { jobs: 0 }), at("online", { jobs: 2197 }), at("online", { seconds: 86_400 }), at("online", { jobs: 3 }), at("online", { jobs: 0 })]
      .sort((a, b) => queueRank(a) - queueRank(b) || 0)
      .map(queueText);
    expect(sorted).toEqual(["No queue", "24 h", "3 jobs", "2,197 jobs", "Paused"]);
    expect(queueText(at("paused", { jobs: 2197 }))).toBe("2,197 jobs · paused");
  });
});
