import { NextResponse } from "next/server";
import { SUBMITTING_MESSAGE, submissionInFlight } from "@/app/api/_lib/submission";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { demoJobs } from "@/lib/qrouter/demo-store";
import { cancelUnsubmittedJob } from "@/lib/qrouter/dispatcher";
import { slimJobForOwner } from "@/lib/qrouter/encoding";
import { cancelProviderJob } from "@/lib/qrouter/execution";
import { apiError } from "@/lib/qrouter/http";
import { accessForJob } from "@/lib/qrouter/providerAccess";
import { requireScope } from "@/lib/qrouter/scopes";
import { createAdminClient } from "@/lib/supabase/admin";

/** What the customer cancelled must not be resubmitted elsewhere. */
const NO_FAILOVER = { failover_enabled: false, timeout_failover_pending: false };

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:write");
    const { id } = await params;
    if (principal.demo) {
      const job = demoJobs.get(id);
      if (!job || job.organization_id !== principal.organizationId) return NextResponse.json({ error: { type: "not_found", message: "Job not found." } }, { status: 404 });
      if (["processing", "completed", "failed", "cancelled"].includes(job.status)) return NextResponse.json({ error: { type: "not_cancellable", message: "This job can no longer be cancelled." } }, { status: 409 });
      job.status = "cancelled";
      job.updated_at = new Date().toISOString();
      return NextResponse.json(slimJobForOwner(job as unknown as Record<string, unknown>));
    }
    const admin = createAdminClient();
    const { data: job, error } = await admin.from("jobs").select("*, quotes!job_id(total)").eq("id", id).eq("organization_id", principal.organizationId).maybeSingle();
    if (error) throw error;
    if (!job) return NextResponse.json({ error: { type: "not_found", message: "Job not found." } }, { status: 404 });
    if (["completed", "failed", "cancelled"].includes(job.status)) return NextResponse.json({ error: { type: "not_cancellable", message: "This job is already terminal." } }, { status: 409 });
    if (job.status === "cancellation_requested") {
      // It may have been asked for by the deadline, which would fail over to another machine.
      await admin.from("jobs").update(NO_FAILOVER).eq("id", id).eq("status", "cancellation_requested");
      return NextResponse.json(slimJobForOwner(job as Record<string, unknown>));
    }
    if (submissionInFlight(job)) return NextResponse.json({ error: { type: "conflict", message: SUBMITTING_MESSAGE } }, { status: 409 });
    if (["submitted", "processing"].includes(job.status) && job.provider_job_id) {
      // The deadline stays: the poller's timeout branch skips a job being
      // cancelled, and gives up on one the provider never confirms.
      const { data: changed, error: updateError } = await admin.from("jobs").update({ status: "cancellation_requested", ...NO_FAILOVER, updated_at: new Date().toISOString() }).eq("id", id).eq("status", job.status).eq("provider_job_id", job.provider_job_id).select("id").maybeSingle();
      if (updateError) throw updateError;
      if (!changed) return NextResponse.json({ error: { type: "conflict", message: "The job changed while cancellation was requested." } }, { status: 409 });
      try {
        await cancelProviderJob(job.selected_backend_id, job.provider_job_id, { access: await accessForJob(job as never, job.selected_backend_id, { alreadySubmitted: true }) });
      } catch (cancelError) {
        await admin.from("jobs").update({ status: job.status, updated_at: new Date().toISOString() }).eq("id", id).eq("status", "cancellation_requested");
        throw cancelError;
      }
      await admin.from("job_events").insert({ job_id: id, type: "job.cancellation_requested", from_status: job.status, to_status: "cancellation_requested" });
      return NextResponse.json(slimJobForOwner({ ...job, status: "cancellation_requested" } as Record<string, unknown>), { status: 202 });
    }

    const completedAt = new Date().toISOString();
    const outcome = await cancelUnsubmittedJob(admin, id, principal.organizationId);
    if (outcome === "submitting") return NextResponse.json({ error: { type: "conflict", message: SUBMITTING_MESSAGE } }, { status: 409 });
    if (outcome !== "cancelled") return NextResponse.json({ error: { type: "conflict", message: "The job changed while cancellation was requested." } }, { status: 409 });
    await admin.from("job_events").insert({ job_id: id, type: "job.cancelled", from_status: job.status, to_status: "cancelled" });
    return NextResponse.json(slimJobForOwner({ ...job, status: "cancelled", completed_at: completedAt } as Record<string, unknown>));
  } catch (error) {
    return apiError(error);
  }
}
