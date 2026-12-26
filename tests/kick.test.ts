import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const after = vi.hoisted(() => vi.fn());
const advanceJob = vi.hoisted(() => vi.fn());
const processWebhookDeliveries = vi.hoisted(() => vi.fn(async () => ({ claimed: 0 })));
const rows = vi.hoisted(() => ({ data: [] as Array<{ id: string }>, filters: [] as Array<[string, unknown]> }));

vi.mock("next/server", () => ({ after }));
vi.mock("@/lib/qrouter/dispatcher", () => ({ advanceJob }));
vi.mock("@/lib/qrouter/webhooks", () => ({ processWebhookDeliveries }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { rows.filters.push([column, value]); return query; },
      limit: async () => ({ data: rows.data, error: null }),
    };
    return { from: () => query };
  },
}));

import { startAfterResponse } from "@/lib/qrouter/kick";

/** The work handed to `after`, run the way Next runs it once the response is sent. */
const runDeferred = () => (after.mock.calls[0][0] as () => Promise<void>)();

describe("starting a job after the response", () => {
  beforeEach(() => {
    after.mockReset();
    advanceJob.mockReset();
    advanceJob.mockResolvedValue({ action: "dispatched", status: "completed" });
    processWebhookDeliveries.mockClear();
    rows.data = [];
    rows.filters = [];
  });

  it("runs nothing until the response has gone, then starts the caller's job and sends webhooks", async () => {
    startAfterResponse("org-1", { jobId: "job-1" });
    expect(advanceJob).not.toHaveBeenCalled();
    await runDeferred();
    expect(advanceJob.mock.calls.map(([, id, org]) => [id, org])).toEqual([["job-1", "org-1"]]);
    expect(processWebhookDeliveries).toHaveBeenCalledTimes(1);
  });

  it("starts the queued jobs of a batch, only within the caller's organization", async () => {
    rows.data = [{ id: "a" }, { id: "b" }];
    startAfterResponse("org-1", { groupId: "group-1" });
    await runDeferred();
    expect(rows.filters).toEqual([["group_id", "group-1"], ["organization_id", "org-1"], ["status", "queued"]]);
    expect(advanceJob.mock.calls.map(([, id]) => id)).toEqual(["a", "b"]);
  });

  it("tries once more when the database queued the job a moment ahead of this server's clock", async () => {
    vi.useFakeTimers();
    try {
      advanceJob.mockResolvedValueOnce({ action: "waiting", status: "queued" });
      startAfterResponse("org-1", { jobId: "job-1" });
      const done = runDeferred();
      await vi.runAllTimersAsync();
      await done;
      expect(advanceJob).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("swallows a failed start, leaving the job for the scheduler", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    advanceJob.mockRejectedValue(new Error("database is away"));
    startAfterResponse("org-1", { jobId: "job-1" });
    await expect(runDeferred()).resolves.toBeUndefined();
    log.mockRestore();
  });

  it("does not fail the request when there is nothing to defer to", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    after.mockImplementation(() => { throw new Error("outside a request scope"); });
    expect(() => startAfterResponse("org-1", { jobId: "job-1" })).not.toThrow();
    log.mockRestore();
  });

  it("keeps the queue scheduled every minute", () => {
    const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: Array<{ path: string; schedule: string }> };
    expect(crons).toContainEqual({ path: "/api/internal/jobs", schedule: "* * * * *" });
  });
});
