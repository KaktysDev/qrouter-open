import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatchJob = vi.hoisted(() => vi.fn());
const pollJob = vi.hoisted(() => vi.fn());
const authorizeCronRequest = vi.hoisted(() => vi.fn(() => true));
const rpc = vi.hoisted(() => vi.fn());
const processWebhookDeliveries = vi.hoisted(() => vi.fn(async () => ({ claimed: 0 })));

vi.mock("@/lib/qrouter/dispatcher", () => ({
  dispatchJob,
  pollJob,
}));

vi.mock("@/lib/security/secrets", () => ({
  authorizeCronRequest,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc }),
}));

vi.mock("@/lib/qrouter/webhooks", () => ({
  processWebhookDeliveries,
}));

import { POST } from "@/app/api/internal/jobs/route";

describe("internal jobs worker isolation", () => {
  beforeEach(() => {
    dispatchJob.mockReset();
    pollJob.mockReset();
    authorizeCronRequest.mockReset();
    authorizeCronRequest.mockReturnValue(true);
    rpc.mockReset();
    processWebhookDeliveries.mockReset();
    processWebhookDeliveries.mockResolvedValue({ claimed: 0 });
  });

  /** A queue that hands out one job per claim, like the database with p_limit 1. */
  const queueOf = (...ids: string[]) => {
    const queue = ids.map((id) => ({ id }));
    rpc.mockImplementation(async (name: string) => ({ data: name === "claim_qrouter_jobs" ? queue.splice(0, 1) : [], error: null }));
  };
  const claims = () => rpc.mock.calls.filter(([name]) => name === "claim_qrouter_jobs");
  const run = async () => (await POST(new Request("http://localhost/api/internal/jobs", { method: "POST" })));

  it("claims one job at a time", async () => {
    queueOf("job-a", "job-b");
    await run();
    expect(claims().map(([, args]) => args.p_limit)).toEqual([1, 1, 1]);
    expect(dispatchJob).toHaveBeenCalledTimes(2);
  });

  it("claims nothing more once a slow run leaves too little time, so the job stays queued", async () => {
    vi.useFakeTimers();
    try {
      queueOf("job-a", "job-b");
      dispatchJob.mockImplementation(async () => { vi.advanceTimersByTime(28_000); });
      const body = await (await run()).json();
      expect(claims()).toHaveLength(1);
      expect(body.updates).toEqual([{ id: "job-a", action: "dispatched" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers webhooks before starting any job", async () => {
    queueOf("job-a");
    const order: string[] = [];
    processWebhookDeliveries.mockImplementation(async () => { order.push("webhooks"); return { claimed: 0 }; });
    dispatchJob.mockImplementation(async () => { order.push("job"); });
    await run();
    expect(order).toEqual(["webhooks", "job"]);
  });

  it("starts queued jobs even while a webhook endpoint is hanging", async () => {
    vi.useFakeTimers();
    try {
      queueOf("job-a");
      let release = () => {};
      processWebhookDeliveries.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ claimed: 1 }); }));
      const pending = run();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(dispatchJob).toHaveBeenCalledTimes(1);
      release();
      expect((await (await pending).json()).webhookDeliveries).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts queued jobs before reporting a webhook failure", async () => {
    queueOf("job-a");
    processWebhookDeliveries.mockRejectedValue(new Error("claim failed"));
    await expect(run()).rejects.toThrow("claim failed");
    expect(dispatchJob).toHaveBeenCalledTimes(1);
  });

  it("carries on with the queue when one dispatch throws", async () => {
    queueOf("job-a", "job-b", "job-c");
    dispatchJob
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("provider exploded"))
      .mockResolvedValueOnce(undefined);

    const response = await POST(new Request("http://localhost/api/internal/jobs", { method: "POST" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(dispatchJob).toHaveBeenCalledTimes(3);
    expect(body.updates).toEqual([
      { id: "job-a", action: "dispatched" },
      { id: "job-b", action: "dispatch_failed" },
      { id: "job-c", action: "dispatched" },
    ]);
  });
});
