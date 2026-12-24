import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn(async (name: string) => ({
  error: null,
  data: name === "purge_expired_circuits" ? [{ job_ids: ["job-a", "job-b"] }, { job_ids: [] }] : null,
}));
const deleteJobArtifacts = vi.fn(async (_ids: string[]) => {});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/qci/v2/refresh", () => ({ refreshIndex: async () => ({ ok: true, wrote: false }) }));
vi.mock("@/lib/qrouter/artifacts", () => ({ deleteJobArtifacts: (ids: string[]) => deleteJobArtifacts(ids) }));

import { GET } from "@/app/api/cron/refresh/route";

describe("the daily job", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rpc.mockClear();
    deleteJobArtifacts.mockClear();
  });

  const call = (token: string) =>
    GET(new Request("http://localhost/api/cron/refresh", { headers: { authorization: `Bearer ${token}` } }));

  it("removes finished rate-limit counters, as the privacy policy says", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    expect((await call("test-cron-secret-value")).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("purge_rate_limit_windows");
  });

  it("clears circuits past their 90 days, including their stored artifacts", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    await call("test-cron-secret-value");
    expect(rpc).toHaveBeenCalledWith("purge_expired_circuits", { p_limit: 200 });
    expect(deleteJobArtifacts).toHaveBeenCalledWith(["job-a", "job-b"]);
  });

  it("still refreshes the index when a clean-up fails", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    vi.spyOn(console, "error").mockImplementation(() => {});
    deleteJobArtifacts.mockRejectedValueOnce(new Error("storage down"));
    expect((await call("test-cron-secret-value")).status).toBe(200);
  });

  it("touches nothing for a caller without the secret", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    expect((await call("wrong")).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(deleteJobArtifacts).not.toHaveBeenCalled();
  });
});
