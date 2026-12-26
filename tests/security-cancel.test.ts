import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  job: null as Record<string, unknown> | null,
  held: true,
  outcome: "cancelled",
  rpcs: [] as Array<[string, unknown]>,
  updates: [] as Array<{ table: string; values: Record<string, unknown>; filters: unknown[] }>,
  attempts: [] as unknown[],
}));
const provider = vi.hoisted(() => ({ submit: vi.fn(), cancel: vi.fn(), status: vi.fn() }));

vi.mock("@/lib/qrouter/execution", () => ({ submitToProvider: provider.submit, cancelProviderJob: provider.cancel, getProviderStatus: provider.status }));
vi.mock("@/lib/qrouter/artifacts", () => ({ storeArtifact: async () => undefined, loadArtifact: async () => null, deleteJobArtifacts: async () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin() }));

function admin() {
  return {
    from: (table: string) => {
      const filters: unknown[] = [];
      let op = "select";
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "order", "not"]) chain[name] = () => chain;
      chain.eq = (column: string, value: unknown) => { filters.push([column, value]); return chain; };
      chain.update = (values: Record<string, unknown>) => { op = "update"; state.updates.push({ table, values, filters }); return chain; };
      chain.insert = () => { op = "insert"; return chain; };
      chain.upsert = async () => ({ error: null });
      chain.maybeSingle = async () => ({ data: op === "update" ? (state.held ? { id: "job-1" } : null) : state.job, error: null });
      chain.then = (done: (value: unknown) => unknown) => done({ data: table === "job_attempts" ? state.attempts : null, error: null });
      return chain;
    },
    rpc: async (name: string, args: unknown) => {
      state.rpcs.push([name, args]);
      return { data: name === "cancel_qrouter_job" ? state.outcome : true, error: null };
    },
  } as never;
}

import type { Principal } from "@/lib/qrouter/auth";
import { getBackend } from "@/lib/qrouter/catalog";
import { dispatchJob, type OrchestratedJob } from "@/lib/qrouter/dispatcher";
import { providerPrice } from "@/lib/qrouter/pricing";
import { cancelExecution } from "@/lib/qrouter/v2-service";

const principal: Principal = { organizationId: "org-1", userId: "user-1", apiKeyId: null, demo: false };
const job = (fields: Record<string, unknown>) => ({ id: "job-1", selected_backend_id: "qci-aer-gpu", provider_job_id: null, ...fields });

beforeEach(() => {
  Object.assign(state, { job: null, held: true, outcome: "cancelled", rpcs: [], updates: [], attempts: [] });
  provider.submit.mockReset();
  provider.cancel.mockReset();
});

describe("cancelling an execution", () => {
  it("releases funds only through the atomic database function", async () => {
    state.job = job({ status: "queued" });
    expect(await cancelExecution(principal, "job-1")).toEqual({ id: "job-1", status: "cancelled" });
    expect(state.rpcs).toEqual([["cancel_qrouter_job", { p_job_id: "job-1", p_organization_id: "org-1" }]]);
  });

  it.each(["submitting", "changed"])("reports a conflict when the database answers %s", async (outcome) => {
    state.job = job({ status: "queued" });
    state.outcome = outcome;
    await expect(cancelExecution(principal, "job-1")).rejects.toMatchObject({ status: 409, code: "execution_changed" });
  });

  it("releases nothing when asked again before the provider has confirmed", async () => {
    state.job = job({ status: "cancellation_requested", provider_job_id: "provider-1" });
    expect(await cancelExecution(principal, "job-1")).toEqual({ id: "job-1", status: "cancellation_requested" });
    expect(state.rpcs).toEqual([]);
    expect(provider.cancel).not.toHaveBeenCalled();
    // A cancellation the deadline started would otherwise fail over elsewhere.
    expect(state.updates.map((update) => update.values)).toEqual([{ failover_enabled: false, timeout_failover_pending: false }]);
  });

  it("asks the provider to stop the job it actually holds", async () => {
    state.job = job({ status: "submitted", provider_job_id: "provider-1" });
    expect(await cancelExecution(principal, "job-1")).toEqual({ id: "job-1", status: "cancellation_requested" });
    expect(state.updates[0].filters).toContainEqual(["provider_job_id", "provider-1"]);
    expect(provider.cancel).toHaveBeenCalledWith("qci-aer-gpu", "provider-1", { access: undefined });
    expect(state.rpcs).toEqual([]);
  });
});

describe("dispatching a job that was cancelled in the meantime", () => {
  it("submits nothing once the claim cannot be renewed", async () => {
    const backend = getBackend("qci-aer-gpu")!;
    const cost = providerPrice(backend, 100).cost!;
    state.held = false;
    await dispatchJob(admin(), {
      id: "job-1", organization_id: "org-1", input_format: "openqasm2", shots: 100, status: "dispatching",
      source: 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[1];\ncreg c[1];\nh q[0];\nmeasure q -> c;',
      selected_backend_id: backend.id, provider_job_id: null, quote_id: "quote-1", analysis: {},
      failover_enabled: false, max_attempts: 1, execution_timeout_seconds: 60,
      execution_deadline_at: null, timeout_failover_pending: false,
      route_decision: {
        pricingVersion: "native-v2", mode: "balanced", selected: backend, providerBudget: cost, reservedTotal: 100,
        candidates: [{ backend, compatible: true, compiled: true, quoteBinding: "binding", estimatedProviderCost: cost, estimatedTotalCost: cost }],
      },
    } as unknown as OrchestratedJob);

    const renewal = state.updates.find((update) => update.table === "jobs" && "lease_expires_at" in update.values);
    expect(renewal?.filters).toContainEqual(["status", "dispatching"]);
    expect(provider.submit).not.toHaveBeenCalled();
    expect(state.rpcs).toEqual([]);
  });
});

describe("cancel_qrouter_job in the SQL files", () => {
  const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
  const files = ["supabase/schema.sql", "supabase/qrouter.sql", "supabase/migrations/20261223000000_restrict_client_writes.sql"];
  const definition = (sql: string) => /create or replace function public\.cancel_qrouter_job[\s\S]*?end \$\$;/.exec(sql)?.[0];

  it("is defined the same way everywhere and is closed to browser roles", () => {
    for (const path of files) {
      const sql = read(path);
      expect(definition(sql), path).toBe(definition(read(files[0])));
      expect(sql, path).toMatch(/revoke all on function public\.cancel_qrouter_job\(uuid, ?uuid\) from public, anon, authenticated;/);
    }
    const body = definition(read(files[0]))!;
    expect(body).toMatch(/for update;/);
    expect(body).toMatch(/status = 'dispatching'[\s\S]*lease_expires_at > now\(\)[\s\S]*return 'submitting'/);
    expect(body.indexOf("for update")).toBeLessThan(body.indexOf("finalize_qrouter_job"));
  });
});
