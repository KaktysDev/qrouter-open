// Follows a submitted job until it stops moving, so the run card does not keep
// showing the status the job was submitted with.

import { onVisibleInterval } from "@/lib/client/visible-interval";
import { isTerminal } from "@/lib/qrouter/duration";

export const JOB_POLL_MS = 3_000;
/** About ten minutes of watching. After that "Open run" still has the answer. */
export const JOB_POLL_LIMIT = 200;

export interface JobSnapshot {
  id: string;
  status: string;
  selected_backend_id: string;
  result?: { counts?: Record<string, number> } | null;
  quote?: { total?: number } | null;
  created_at?: string;
  started_at?: string | null;
  completed_at?: string | null;
}

/** What the run card shows of a job, whichever endpoint it came from. */
export function runFromJob(job: JobSnapshot) {
  return {
    id: job.id,
    status: job.status,
    backend: job.selected_backend_id,
    counts: job.result?.counts,
    /** JSON and CSV exist only for a job that has a result. */
    hasResult: Boolean(job.result),
    total: job.quote?.total,
  };
}

/** Calls `onJob` with each fresh copy; returns a function that stops watching. */
export function watchJob(id: string, onJob: (job: JobSnapshot) => void): () => void {
  let stopped = false;
  let inFlight = false;
  let checks = 0;

  async function check() {
    if (stopped || inFlight) return;
    inFlight = true;
    checks += 1;
    try {
      const response = await fetch(`/api/v1/jobs/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (response.ok) {
        const job = (await response.json()) as JobSnapshot;
        if (stopped) return;
        onJob(job);
        if (isTerminal(job.status)) stop();
      } else if ([401, 403, 404].includes(response.status)) {
        stop();
      }
    } catch {
      // A dropped request is not an answer; the next tick asks again.
    } finally {
      inFlight = false;
      if (checks >= JOB_POLL_LIMIT) stop();
    }
  }

  const clear = onVisibleInterval(() => void check(), JOB_POLL_MS);
  function stop() {
    if (stopped) return;
    stopped = true;
    clear();
  }
  return stop;
}
