// ─────────────────────────────────────────────────────────────────────────────
// Fleet execution scheduler.
//
// Polls active provider runs, flushes the webhook outbox, then starts queued
// jobs one at a time. Authenticated with CRON_SECRET and run every minute by
// vercel.json (or any scheduler outside Vercel). A job normally starts as soon
// as it is submitted; this is the backstop.
//
// The per-job mechanics live in @/lib/qrouter/dispatcher, which is shared with
// the caller-scoped POST /api/v1/jobs/{id}/advance so both paths produce exactly
// the same state transitions and settlement.
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import { mapWithConcurrency } from "@/lib/qrouter/concurrency";
import { dispatchJob, pollJob, type OrchestratedJob } from "@/lib/qrouter/dispatcher";
import { JOB_LEASE_SECONDS } from "@/lib/qrouter/orchestration";
import { processWebhookDeliveries } from "@/lib/qrouter/webhooks";
import { authorizeCronRequest } from "@/lib/security/secrets";
import { createAdminClient } from "@/lib/supabase/admin";

const POLL_CONCURRENCY = 8;
/**
 * A simulation runs on this thread for up to 40 seconds, so jobs are claimed one
 * at a time and none is claimed late: a claimed job always has time to finish.
 */
const CLAIM_WINDOW_MS = 10_000;
/** The first job may start a little later, so slow polls cannot starve the queue. */
const FIRST_CLAIM_WINDOW_MS = 15_000;
const MAX_STARTS = 25;
/** Polls and webhooks still running after this carry on beside the queue. */
const QUICK_WORK_MS = 10_000;

async function atMost(ms: number, work: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
}

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!authorizeCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const startedAt = Date.now();
  const admin = createAdminClient();

  // Quick work first: a long simulation must not hold up polls or webhooks.
  const quickWork = (async () => {
    const { data: active, error } = await admin.rpc("claim_qrouter_poll_jobs", { p_limit: 25, p_lease_seconds: JOB_LEASE_SECONDS });
    if (error) throw error;
    const polled = await mapWithConcurrency((active ?? []) as OrchestratedJob[], POLL_CONCURRENCY, async (job) => {
      try {
        await pollJob(admin, job);
        return { id: job.id, action: "polled" as const };
      } catch (pollError) {
        console.error(`Failed to poll job ${job.id}`, pollError);
        return { id: job.id, action: "poll_failed" as const };
      }
    });
    return { polled, webhookDeliveries: await processWebhookDeliveries(25) };
  })();
  // An error there is raised at the end: it must not stop queued jobs.
  await atMost(QUICK_WORK_MS, quickWork.catch(() => {}));

  const started: Array<{ id: string; action: "dispatched" | "dispatch_failed" }> = [];
  while (started.length < MAX_STARTS && Date.now() - startedAt < (started.length ? CLAIM_WINDOW_MS : FIRST_CLAIM_WINDOW_MS)) {
    const { data, error } = await admin.rpc("claim_qrouter_jobs", { p_limit: 1, p_lease_seconds: JOB_LEASE_SECONDS });
    if (error) throw error;
    const job = ((data ?? []) as OrchestratedJob[])[0];
    if (!job) break;
    try {
      await dispatchJob(admin, job);
      started.push({ id: job.id, action: "dispatched" });
    } catch (dispatchError) {
      console.error(`Failed to dispatch job ${job.id}`, dispatchError);
      started.push({ id: job.id, action: "dispatch_failed" });
    }
  }
  const { polled, webhookDeliveries } = await quickWork;
  return NextResponse.json({
    claimed: started.length,
    polled: polled.length,
    webhookDeliveries: webhookDeliveries.claimed,
    updates: [...polled, ...started],
  });
}

// Vercel Cron invokes routes with GET; POST remains available to external schedulers.
export const GET = POST;
