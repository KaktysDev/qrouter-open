// What the usage figures count. Only a completed job ran and was paid for: a
// failed or cancelled one gets its reserved money back, and a waiting one has
// not run yet.

export interface UsageJob {
  status: string;
  shots: number | null;
  ledger_entries: Array<{ type: string; amount: number | string }> | null;
}

const RUNNING = new Set(["dispatching", "submitted", "processing", "cancellation_requested"]);

export function jobState(status: string): "done" | "failed" | "running" | "waiting" {
  if (status === "completed") return "done";
  if (status === "failed" || status === "cancelled") return "failed";
  return RUNNING.has(status) ? "running" : "waiting";
}

/** What was actually charged, which can be less than the quote. The ledger stores it as a negative amount. */
export function jobSpend(job: UsageJob): number {
  if (job.status !== "completed") return 0;
  return (job.ledger_entries ?? []).reduce(
    (sum, entry) => (entry.type === "charge" ? sum - (Number(entry.amount) || 0) : sum),
    0,
  );
}

export function jobShots(job: UsageJob): number {
  return job.status === "completed" ? (job.shots ?? 0) : 0;
}
