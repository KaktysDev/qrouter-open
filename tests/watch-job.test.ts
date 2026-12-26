import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOB_POLL_LIMIT, JOB_POLL_MS, runFromJob, watchJob } from "@/components/chat/watchJob";

const job = (status: string, extra: Record<string, unknown> = {}) => ({ id: "job-1", status, selected_backend_id: "qci-aer-gpu", ...extra });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ticks = (count: number) => vi.advanceTimersByTimeAsync(count * JOB_POLL_MS);

describe("watching a submitted job", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(["completed", "failed", "cancelled"])("follows the job until it is %s, then stops asking", async (settled) => {
    fetchMock
      .mockResolvedValueOnce(reply(job("queued")))
      .mockResolvedValueOnce(reply(job("processing")))
      .mockResolvedValue(reply(job(settled)));
    const seen: string[] = [];
    watchJob("job-1", (next) => seen.push(next.status));

    await ticks(10);
    expect(seen).toEqual(["queued", "processing", settled]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/jobs/job-1");
  });

  it("carries on after a dropped request or a server error", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(reply({ error: {} }, 500))
      .mockResolvedValue(reply(job("completed")));
    const onJob = vi.fn();
    watchJob("job-1", onJob);

    await ticks(5);
    expect(onJob).toHaveBeenCalledTimes(1);
  });

  it("stops when the job cannot be read", async () => {
    fetchMock.mockImplementation(async () => reply({ error: {} }, 404));
    watchJob("job-1", vi.fn());
    await ticks(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a job that never settles", async () => {
    fetchMock.mockImplementation(async () => reply(job("queued")));
    watchJob("job-1", vi.fn());
    await ticks(JOB_POLL_LIMIT + 20);
    expect(fetchMock).toHaveBeenCalledTimes(JOB_POLL_LIMIT);
  });

  it("says nothing more once stopped, even with a request in flight", async () => {
    let answer: (response: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const onJob = vi.fn();
    const stop = watchJob("job-1", onJob);

    await ticks(1);
    stop();
    answer(reply(job("completed")));
    await ticks(5);
    expect(onJob).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("offers result files only for a job that has a result", () => {
    expect(runFromJob(job("queued", { result: null })).hasResult).toBe(false);
    expect(runFromJob(job("failed")).hasResult).toBe(false);
    expect(runFromJob(job("completed", { result: { counts: { "00": 4 } }, quote: { total: 0.5 } })))
      .toMatchObject({ hasResult: true, counts: { "00": 4 }, total: 0.5, backend: "qci-aer-gpu" });
  });
});
