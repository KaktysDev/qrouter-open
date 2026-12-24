// Live pre-flight quote for the chat's job-confirmation card: runs the real
// routing engine (compatibility → constraints → scoring → quote) WITHOUT
// executing anything, so the user confirms against QRouter's numbers — never
// the model's. Mirrors /api/v1/ai/route-advice minus the LLM commentary.

import { NextResponse } from "next/server";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { requireScope } from "@/lib/qrouter/scopes";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import { backendsForRequest, ownCostEstimator } from "@/lib/qrouter/providerAccess";
import { loadRoutingContext } from "@/lib/qrouter/routingContext";
import { publicEncoding, slimAnalysis, slimTranspilation } from "@/lib/qrouter/encoding";
import { publicTranspilation } from "@/lib/qrouter/transpiler";
import { createJobSchema, invalidRequestMessage } from "@/lib/qrouter/validation";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:read");
    const parsed = createJobSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: { type: "invalid_request", message: invalidRequestMessage(parsed.error, "The proposal is invalid."), details: parsed.error.flatten() } },
        { status: 400 },
      );
    }
    const input = parsed.data;
    const analysis = analyzeCircuit(input.circuit, input.format);

    const { snapshot, backends: catalog } = await loadRoutingContext(principal.demo);
    const backends = await backendsForRequest(principal, catalog, input.target);
    const prepared = await prepareExecution({
      estimateOwnCost: ownCostEstimator(principal.organizationId),
      backends,
      analysis,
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
    });
    const { decision, quote } = prepared;

    return NextResponse.json({
      analysis: {
        qubits: analysis.qubits,
        depth: analysis.depth,
        gates: analysis.gates,
        twoQubitGates: analysis.twoQubitGates,
        complexity: analysis.complexity,
        workloadKind: analysis.workloadKind,
      },
      compiledAnalysis: slimAnalysis(prepared.executionAnalysis),
      transpilation: slimTranspilation(publicTranspilation(prepared.transpilation)),
      decision: {
        selected: {
          id: decision.selected.id,
          displayName: decision.selected.displayName,
          provider: decision.selected.provider,
          kind: decision.selected.kind,
          queueSeconds: decision.selected.queueSeconds,
        },
        explanation: decision.explanation,
        encoding: decision.encoding ? publicEncoding(decision.encoding) : decision.encoding,
        candidates: decision.candidates.map((candidate) => ({
          backend: {
            id: candidate.backend.id,
            displayName: candidate.backend.displayName,
            kind: candidate.backend.kind,
            provider: candidate.backend.provider,
          },
          compatible: candidate.compatible,
          score: candidate.score,
          estimatedProviderCost: candidate.estimatedProviderCost,
          estimatedTotalCost: candidate.estimatedTotalCost,
          pricingEvidence: candidate.pricingEvidence,
          paretoOptimal: candidate.paretoOptimal,
          rejectionReasons: candidate.rejectionReasons,
          quoteBinding: candidate.quoteBinding,
          compiled: candidate.compiled,
        })),
      },
      encoding: publicEncoding(prepared.encoding),
      quote,
    });
  } catch (error) {
    return apiError(error);
  }
}
