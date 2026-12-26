// What happens to a run when the process carrying it dies, or a provider will
// not stop it. Turning on the every-minute queue run makes these paths live.

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  attempts: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  rpcs: [] as Array<[string, Record<string, unknown>]>,
  settleFails: false,
  attemptWriteFails: false,
}));
const provider = vi.hoisted(() => ({ submit: vi.fn(), cancel: vi.fn(), status: vi.fn() }));

vi.mock("@/lib/qrouter/execution", () => ({ submitToProvider: provider.submit, cancelProviderJob: provider.cancel, getProviderStatus: provider.status }));
vi.mock("@/lib/qrouter/artifacts", () => ({ storeArtifact: async () => undefined, loadArtifact: async () => null, deleteJobArtifacts: async () => undefined }));

import { getBackend } from "@/lib/qrouter/catalog";
import { ABANDON_AFTER_DEADLINE_MS, dispatchJob, pollJob, type OrchestratedJob } from "@/lib/qrouter/dispatcher";
import { providerPrice } from "@/lib/qrouter/pricing";

function admin() {
  return {
    from: (table: string) => {
      let op = "select";
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "order", "eq", "not"]) chain[name] = () => chain;
      chain.update = (values: Record<string, unknown>) => { op = "update"; state.updates.push({ table, values }); return chain; };
      chain.insert = () => { op = "insert"; return chain; };
      chain.upsert = async () => ({ error: null });
      chain.maybeSingle = async () => ({ data: { id: "job-1" }, error: null });
      chain.then = (done: (value: unknown) => unknown) => done({
        data: table === "job_attempts" && op === "select" ? state.attempts : null,
        error: state.attemptWriteFails && table === "job_attempts" && op === "update" ? { message: "write failed" } : null,
      });
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.rpcs.push([name, args]);
      return name === "finalize_qrouter_job" && state.settleFails ? { data: null, error: { message: "database away" } } : { data: true, error: null };
    },
  } as never;
}

const backend = getBackend("qci-aer-gpu")!;
const cost = providerPrice(backend, 100).cost!;
const job = (fields: Partial<OrchestratedJob> = {}) => ({
  id: "job-1", organization_id: "org-1", input_format: "openqasm2", shots: 100, status: "dispatching",
  source: 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[1];\ncreg c[1];\nh q[0];\nmeasure q -> c;',
  selected_backend_id: backend.id, provider_job_id: null, quote_id: "quote-1", analysis: {},
  failover_enabled: false, max_attempts: 1, execution_timeout_seconds: 60,
  execution_deadline_at: null, timeout_failover_pending: false,
  route_decision: {
    pricingVersion: "native-v2", mode: "balanced", selected: backend, providerBudget: cost, reservedTotal: 100,
    candidates: [{ backend, compatible: true, compiled: true, quoteBinding: "binding", estimatedProviderCost: cost, estimatedTotalCost: cost }],
  },
  ...fields,
}) as unknown as OrchestratedJob;

const attempt = (status: string, response: Record<string, unknown> = {}) => ({
  attempt: 1, backend_id: backend.id, provider_job_id: "run-1", status, request: {},
  response: { ...response, billing: { status: "internal-tariff", estimated: cost, actual: cost } },
});
const finalized = () => state.rpcs.filter(([name]) => name === "finalize_qrouter_job").map(([, args]) => args);
const jobWrites = () => state.updates.filter((update) => update.table === "jobs").map((update) => update.values);

beforeEach(() => {
  Object.assign(state, { attempts: [], updates: [], rpcs: [], settleFails: false, attemptWriteFails: false });
  provider.submit.mockReset();
  provider.cancel.mockReset();
  provider.status.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("picking up a run that already happened", () => {
  it("settles a finished run from its record instead of repeating or failing it", async () => {
    state.attempts = [attempt("completed", { counts: { "0": 51, "1": 49 } })];
    await dispatchJob(admin(), job());
    expect(provider.submit).not.toHaveBeenCalled();
    expect(finalized()).toEqual([expect.objectContaining({ p_status: "completed", p_result: { counts: { "0": 51, "1": 49 } }, p_actual_provider_cost: cost })]);
  });

  it("follows a submitted run instead of sending it again", async () => {
    state.attempts = [attempt("submitted")];
    await dispatchJob(admin(), job());
    expect(provider.submit).not.toHaveBeenCalled();
    expect(finalized()).toEqual([]);
    expect(jobWrites()).toContainEqual(expect.objectContaining({ status: "submitted", provider_job_id: "run-1", lease_expires_at: null }));
  });
});

describe("a run that finished but could not be settled", () => {
  it("keeps a lease, so the queue picks it up again, and is not marked failed", async () => {
    provider.submit.mockResolvedValue({ providerJobId: "run-1", status: "completed", result: { counts: { "0": 100 }, shots: 100 } });
    state.settleFails = true;
    await expect(dispatchJob(admin(), job())).rejects.toBeTruthy();

    const written = jobWrites().find((values) => values.provider_job_id === "run-1")!;
    expect(Date.parse(written.lease_expires_at as string)).toBeGreaterThan(Date.now());
    expect(jobWrites().map((values) => values.status)).not.toContain("queued");
    expect(state.updates.filter((update) => update.table === "job_attempts").map((update) => update.values.status)).not.toContain("failed");
    expect(finalized().map((args) => args.p_status)).toEqual(["completed"]);
  });
});

describe("a run past its deadline", () => {
  const running = (deadline: number) => job({ status: "processing", provider_job_id: "run-1", execution_deadline_at: new Date(deadline).toISOString() });

  it("still collects the result when the provider refuses to stop it", async () => {
    provider.cancel.mockRejectedValue(new Error("cannot cancel a running job"));
    provider.status.mockResolvedValue({ status: "completed", result: { counts: { "0": 100 }, shots: 100 } });
    state.attempts = [attempt("processing")];
    await pollJob(admin(), running(Date.now() - 1_000));
    expect(finalized().map((args) => args.p_status)).toEqual(["completed"]);
  });

  it("is given up on once it has neither stopped nor reported for a day", async () => {
    provider.cancel.mockRejectedValue(new Error("gone"));
    provider.status.mockRejectedValue(new Error("gone"));
    state.attempts = [attempt("processing")];
    await pollJob(admin(), running(Date.now() - ABANDON_AFTER_DEADLINE_MS - 1_000));
    expect(finalized().map((args) => args.p_status)).toEqual(["failed"]);
  });

  it("is given up on when its report stays unreadable for a day", async () => {
    provider.cancel.mockRejectedValue(new Error("done"));
    provider.status.mockResolvedValue({ status: "completed", result: { counts: { x: 1 }, metadata: { key_encoding: "decimal" } } });
    state.attempts = [attempt("processing")];
    await pollJob(admin(), running(Date.now() - ABANDON_AFTER_DEADLINE_MS - 1_000));
    expect(finalized().map((args) => args.p_status)).toEqual(["failed"]);
  });

  it("is kept while the deadline has only just passed", async () => {
    provider.cancel.mockRejectedValue(new Error("busy"));
    provider.status.mockRejectedValue(new Error("busy"));
    await pollJob(admin(), running(Date.now() - 1_000));
    expect(finalized()).toEqual([]);
  });

  it("schedules no retry when the old run could not be recorded as ended", async () => {
    provider.status.mockResolvedValue({ status: "failed", error: "device error" });
    state.attemptWriteFails = true;
    await pollJob(admin(), running(Date.now() + 60_000));
    expect(jobWrites().map((values) => values.status)).not.toContain("queued");
    expect(finalized()).toEqual([]);
  });
});
