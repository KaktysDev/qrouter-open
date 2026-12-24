import { NextResponse } from "next/server";
import { refreshIndex } from "@/lib/qci/v2/refresh";
import { logRedactedError } from "@/lib/security/log";
import { authorizeCronRequest } from "@/lib/security/secrets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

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
