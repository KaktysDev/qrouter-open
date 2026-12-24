import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/qci/v2/refresh", () => ({ refreshIndex: async () => ({ ok: true, wrote: false }) }));

import { GET } from "@/app/api/cron/refresh/route";

describe("the daily job", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    rpc.mockClear();
  });

  const call = (token: string) =>
    GET(new Request("http://localhost/api/cron/refresh", { headers: { authorization: `Bearer ${token}` } }));

  it("removes finished rate-limit counters, as the privacy policy says", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    expect((await call("test-cron-secret-value")).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("purge_rate_limit_windows");
  });

  it("touches nothing for a caller without the secret", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value");
    expect((await call("wrong")).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
});
