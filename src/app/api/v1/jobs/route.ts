import { createHash, randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { storeArtifact } from "@/lib/qrouter/artifacts";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { demoJobs, type StoredJob } from "@/lib/qrouter/demo-store";
import { submitToProvider } from "@/lib/qrouter/execution";
import { apiError } from "@/lib/qrouter/http";
import { assertJobCapacity } from "@/lib/qrouter/limits";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import { backendsForRequest, ownCostEstimator } from "@/lib/qrouter/providerAccess";
import { defaultTimeoutSeconds } from "@/lib/qrouter/route";
import { loadRoutingContext } from "@/lib/qrouter/routingContext";
import { normalizeProviderResult } from "@/lib/qrouter/results";
import { assertTargetAllowed, backendsForPrincipal, requireScope } from "@/lib/qrouter/scopes";
import { slimJobForClient, slimJobForList, slimJobForOwner } from "@/lib/qrouter/encoding";
import { publicTranspilation } from "@/lib/qrouter/transpiler";
import { startAfterResponse } from "@/lib/qrouter/kick";
import { createJobSchema, invalidRequestMessage } from "@/lib/qrouter/validation";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// Job creation compiles the circuit on the remote Qiskit worker before
// responding, so it needs more than the platform default timeout.
export const maxDuration = 60;

const LIST_SELECT = "id,project_id,request_id,name,input_format,shots,target,routing_mode,status,selected_backend_id,failover_enabled,max_attempts,execution_deadline_at,analysis,route_decision,result,error,created_at,updated_at,started_at,completed_at,quotes!job_id(total)";
const SUMMARY_SELECT = "id,name,status,selected_backend_id,shots,created_at,updated_at,started_at,completed_at,analysis,quotes!job_id(total)";

export async function GET(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:read");
    const summary = new URL(request.url).searchParams.get("view") === "summary";
    const slim = summary ? slimJobForList : slimJobForClient;
    if (principal.demo) {
      const data = [...demoJobs.values()]
        .filter((job) => job.organization_id === principal.organizationId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((job) => slim(job as unknown as Record<string, unknown>));
      return NextResponse.json({ object: "list", data });
    }
    const admin = createAdminClient();
    // `started_at` and the quote total are what the Activity table needs to show
    // real elapsed time and real cost without a second round-trip per row.
    // Circuit source / compiled QASM stay on GET /jobs/:id and /transpiled —
    // the list must not re-ship them on every 5s poll.
    // `view=summary` goes further: encoding traces and route_decision stay off
    // the poll payload. The console inspector loads those from GET /jobs/:id.
    const { data, error } = await admin.from("jobs").select(summary ? SUMMARY_SELECT : LIST_SELECT).eq("organization_id", principal.organizationId).order("created_at", { ascending: false }).limit(100);
    if (error) throw error;
    return NextResponse.json({
      object: "list",
      data: (data ?? []).map((job) => slim(job as Record<string, unknown>)),
    });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:write");
    const parsed = createJobSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: { type: "invalid_request", message: invalidRequestMessage(parsed.error, "The request body is invalid."), details: parsed.error.flatten() } }, { status: 400 });
    }
    const input = parsed.data;
    const originalAnalysis = analyzeCircuit(input.circuit, input.format);
    const { snapshot, backends: catalog } = await loadRoutingContext(principal.demo);
    const backends = await backendsForRequest(principal, catalog, input.target);
    assertTargetAllowed(principal, input.target, backends);
    const prepared = await prepareExecution({
      backends: backendsForPrincipal(principal, backends),
      analysis: originalAnalysis,
      shots: input.shots,
      target: input.target,
      mode: input.routing_mode,
      constraints: input.constraints,
      qciSnapshotId: snapshot.id,
      qciTimestamp: snapshot.ts,
      optimizationLevel: input.optimization_level,
      source: input.circuit,
      format: input.format,
      failover: { enabled: input.failover, max_attempts: input.max_attempts },
      estimateOwnCost: ownCostEstimator(principal.organizationId),
    });
    const { decision, quote, executionAnalysis } = prepared;
    const analysis = { ...originalAnalysis, transpilation: publicTranspilation(prepared.transpilation), encoding: prepared.encoding };
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || null;
    const requestId = request.headers.get("x-request-id")?.trim() || randomUUID();
    const now = new Date().toISOString();
    const jobId = randomUUID();

    if (principal.demo) {
      if (idempotencyKey) {
        const existing = [...demoJobs.values()].find((job) => job.organization_id === principal.organizationId && (job as StoredJob & { idempotency_key?: string }).idempotency_key === idempotencyKey);
        if (existing) return NextResponse.json(slimJobForOwner(existing as unknown as Record<string, unknown>));
      }
      const base: StoredJob & { idempotency_key?: string } = {
        id: jobId, organization_id: principal.organizationId, name: input.name ?? null,
        input_format: input.format, source: input.circuit, shots: input.shots, target: input.target,
        routing_mode: input.routing_mode, status: "submitted", selected_backend_id: decision.selected.id,
        analysis, route_decision: decision, quote, result: null, error: null,
        created_at: now, updated_at: now, completed_at: null, idempotency_key: idempotencyKey ?? undefined,
      };
      demoJobs.set(jobId, base);
      try {
        const bundle = prepared.bundles.find((item) => item.backend_id === decision.selected.id);
        if (!bundle) throw new Error("The selected backend has no compiled execution bundle.");
        const submission = await submitToProvider(decision.selected.id, executionAnalysis, input.shots, jobId, bundle, { localDemo: true });
        base.status = submission.status === "completed" ? "completed" : "submitted";
        base.result = submission.result ? normalizeProviderResult(decision.selected.id, submission.result, input.shots, prepared.encoding?.selected_bundle?.decode_map) : null;
        base.updated_at = new Date().toISOString();
        base.completed_at = submission.status === "completed" ? base.updated_at : null;
      } catch (error) {
        base.status = "failed";
        base.error = { message: error instanceof Error ? error.message : "Execution failed." };
      }
      return NextResponse.json(slimJobForOwner(base as unknown as Record<string, unknown>), { status: 201 });
    }

    const admin = createAdminClient();
    if (idempotencyKey) {
      const { data: existing } = await admin.from("jobs").select("*").eq("organization_id", principal.organizationId).eq("idempotency_key", idempotencyKey).maybeSingle();
      // Terminal failures release their idempotency key so the same deployment
      // (e.g. a repository commit) can be retried after the cause is fixed.
      if (existing && !["failed", "cancelled"].includes(existing.status as string)) {
        return NextResponse.json(slimJobForOwner(existing as Record<string, unknown>));
      }
      if (existing) {
        const { error: unpinError } = await admin.from("jobs").update({ idempotency_key: null, updated_at: new Date().toISOString() }).eq("id", existing.id);
        if (unpinError) throw unpinError;
      }
    }
    await assertJobCapacity(principal.organizationId);
    const sourceHash = createHash("sha256").update(input.circuit).digest("hex");
    const { error: jobError } = await admin.from("jobs").insert({
      id: jobId, organization_id: principal.organizationId, user_id: principal.userId,
      api_key_id: principal.apiKeyId, idempotency_key: idempotencyKey, name: input.name,
      request_id: requestId,
      input_format: input.format, source: input.circuit, source_hash: sourceHash, shots: input.shots,
      target: input.target, routing_mode: input.routing_mode, constraints: input.constraints,
      analysis, route_decision: decision, selected_backend_id: decision.selected.id, status: "quoted",
      failover_enabled: input.failover, max_attempts: input.max_attempts, execution_timeout_seconds: input.timeout_seconds ?? defaultTimeoutSeconds(decision.selected), next_attempt_at: now,
    });
    if (jobError) throw jobError;
    // Artifacts are a convenience copy of the source/compiled circuit. A storage
    // outage must not fail a job whose row is already committed.
    await Promise.all([
      storeArtifact({ jobId, organizationId: principal.organizationId, kind: "source", content: input.circuit }),
      storeArtifact({
        jobId,
        organizationId: principal.organizationId,
        kind: "transpiled",
        content: prepared.transpilation.artifactQasm ?? prepared.transpilation.qasm,
      }),
    ].map((pending) => pending.catch((artifactError) => {
      console.error(`Failed to store artifact for job ${jobId}`, artifactError);
    })));
    // Quote storage, credit reservation, and the queued/awaiting_payment
    // transition happen in one transaction so a crash cannot strand the job in
    // a half-transitioned state or leak a reservation.
    const { data: outcome, error: queueError } = await admin.rpc("queue_job_with_quote", {
      p_job_id: jobId,
      p_provider_cost: quote.providerCost,
      p_transpiler_fee: quote.transpilerFee,
      p_platform_fee: quote.platformFee,
      p_total: quote.total,
      p_rate_snapshot: quote.rateSnapshot,
      p_expires_at: quote.expiresAt,
    });
    if (queueError) throw queueError;
    if (outcome === "awaiting_payment") {
      return NextResponse.json({ error: { type: "insufficient_credits", message: "Add credits before running this task.", quote, job_id: jobId } }, { status: 402 });
    }
    const { data: created, error } = await admin.from("jobs").select("*").eq("id", jobId).single();
    if (error) throw error;
    startAfterResponse(principal.organizationId, { jobId });
    return NextResponse.json(slimJobForOwner({ ...created, quote } as Record<string, unknown>), { status: 202 });
  } catch (error) {
    return apiError(error);
  }
}
