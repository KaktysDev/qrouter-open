// Starts a job as soon as it is queued, after the response has gone out, so
// nobody waits for a scheduler. The every-minute queue run in vercel.json is the
// backstop: retries, provider polling, jobs unlocked by a payment, webhooks,
// and anything a start here does not finish.

import { after } from "next/server";
import { advanceJob } from "@/lib/qrouter/dispatcher";
import { processWebhookDeliveries } from "@/lib/qrouter/webhooks";
import { createAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminClient>;

/** A batch can queue many jobs at once; the scheduler takes the rest. */
export const MAX_STARTED_PER_REQUEST = 4;
/** No further job is started after this, so the last one has time to finish. */
const START_WINDOW_MS = 10_000;
/** The database stamps the queue time, so a server clock a little behind it sees "not yet". */
const CLOCK_SKEW_WAIT_MS = 1_500;

async function start(admin: AdminClient, jobId: string, organizationId: string) {
  const outcome = await advanceJob(admin, jobId, organizationId);
  if (outcome?.action !== "waiting" || outcome.status !== "queued") return;
  await new Promise((resolve) => setTimeout(resolve, CLOCK_SKEW_WAIT_MS));
  await advanceJob(admin, jobId, organizationId);
}

async function queuedInGroup(admin: AdminClient, groupId: string, organizationId: string) {
  const { data, error } = await admin.from("jobs").select("id")
    .eq("group_id", groupId).eq("organization_id", organizationId).eq("status", "queued")
    .limit(MAX_STARTED_PER_REQUEST);
  if (error) throw error;
  return (data ?? []).map((row) => String(row.id));
}

/**
 * Never throws and never delays the response: a job that cannot be started here
 * stays queued for the scheduler.
 */
export function startAfterResponse(organizationId: string, queued: { jobId: string } | { groupId: string }) {
  const task = async () => {
    try {
      const admin = createAdminClient();
      const jobIds = "jobId" in queued ? [queued.jobId] : await queuedInGroup(admin, queued.groupId, organizationId);
      const startedAt = Date.now();
      for (const jobId of jobIds) {
        if (Date.now() - startedAt >= START_WINDOW_MS) break;
        await start(admin, jobId, organizationId);
      }
      await processWebhookDeliveries(10);
    } catch (error) {
      console.error("Could not start a queued job; the scheduler will retry it.", error);
    }
  };
  try {
    after(task);
  } catch (error) {
    // `after` needs a request scope. Without one the scheduler picks the job up.
    console.error("Could not schedule a job start; the scheduler will run it.", error);
  }
}
