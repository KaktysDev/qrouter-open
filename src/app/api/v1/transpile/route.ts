import { NextResponse } from "next/server";
import { publicBackend } from "@/lib/qrouter/catalog";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import { backendsForRequest, ownCostEstimator } from "@/lib/qrouter/providerAccess";
import { loadRoutingContext } from "@/lib/qrouter/routingContext";
import { createJobSchema, invalidRequestMessage } from "@/lib/qrouter/validation";
import { publicTranspilation } from "@/lib/qrouter/transpiler";

export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    const parsed = createJobSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: { type: "invalid_request", message: invalidRequestMessage(parsed.error, "The request body is invalid."), details: parsed.error.flatten() } },
        { status: 400 },
      );
    }
    const input = parsed.data;
    const originalAnalysis = analyzeCircuit(input.circuit, input.format);
    const { snapshot, backends: catalog } = await loadRoutingContext(principal.demo);
    const backends = await backendsForRequest(principal, catalog, input.target);
    const result = await prepareExecution({
      estimateOwnCost: ownCostEstimator(principal.organizationId),
      backends,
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
    });
    const transpilation = publicTranspilation(result.transpilation);
    return NextResponse.json({
      object: "transpilation",
      originalAnalysis,
      compiledAnalysis: result.executionAnalysis,
      transpilation,
      // The catalog's typed-in queue and quality estimates stay out of responses.
      route: {
        ...result.decision,
        selected: publicBackend(result.decision.selected),
        candidates: result.decision.candidates.map((candidate) => ({ ...candidate, backend: publicBackend(candidate.backend) })),
      },
      quote: result.quote,
      encoding: result.encoding,
    });
  } catch (error) {
    return apiError(error);
  }
}
