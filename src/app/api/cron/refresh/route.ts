import { NextResponse } from "next/server";
import { refreshIndex } from "@/lib/qci/v2/refresh";
import { deleteJobArtifacts } from "@/lib/qrouter/artifacts";
import { logRedactedError } from "@/lib/security/log";
import { authorizeCronRequest } from "@/lib/security/secrets";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

// Rate-limit counters mean nothing once their window closes, and the privacy
// policy says they are removed. Nothing else runs this.
async function purgeRateCounters() {
  try {
    const { error } = await createAdminClient().rpc("purge_rate_limit_windows");
    if (error) throw error;
  } catch (error) {
    logRedactedError("rate counter purge failed", error);
  }
}

// Circuits carry a 90-day expiry, which the privacy policy states. The database
// clears their content; the stored artifact objects can only be removed here.
async function purgeExpiredCircuits() {
  try {
    const { data, error } = await createAdminClient().rpc("purge_expired_circuits", { p_limit: 200 });
    if (error) throw error;
    const jobIds = ((data ?? []) as { job_ids?: string[] }[]).flatMap((row) => row.job_ids ?? []);
    if (jobIds.length) await deleteJobArtifacts(jobIds);
  } catch (error) {
    logRedactedError("expired circuit purge failed", error);
  }
}

// The cron is scheduled for the morning ET, but Vercel fires crons on a
// best-effort schedule (can drift by many minutes), so we DON'T gate on the exact
// time. The engine computes at most once per ET calendar day (idempotency), so
// whenever the job actually fires that day it records the day's point.
// `force=true` (or POST) bypasses that once-a-day guard.
async function run(req: Request) {
  if (!authorizeCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "true" || req.method === "POST";

  await purgeRateCounters();
  await purgeExpiredCircuits();

  const result = await refreshIndex({ force }).catch((error) => {
    logRedactedError("index refresh failed", error);
    return { ok: false, wrote: false, error: "The refresh failed. See the server logs." };
  });
  return NextResponse.json({ v2: result }, { status: result.ok ? 200 : 500 });
}

export async function GET(req: Request) {
  return run(req);
}

export async function POST(req: Request) {
  return run(req);
}
