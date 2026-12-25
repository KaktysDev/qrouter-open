import { NextResponse } from "next/server";
import { z } from "zod";
import { queueText, type MachineFigures } from "@/lib/qci/figures";
import { liveFigures } from "@/lib/qci/machines";
import { generateGeminiText, isGeminiConfigured } from "@/lib/ai/gemini";
import { createAIChatCompletion, isAIInferenceConfigured } from "@/lib/ai/inference";
import { consumeAssistantQuota, recordAssistantTokens } from "@/lib/ai/limits";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { resolvePrincipal, type Principal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import { backendsForRequest, ownCostEstimator } from "@/lib/qrouter/providerAccess";
import { routeCircuit } from "@/lib/qrouter/route";
import { loadRoutingContext } from "@/lib/qrouter/routingContext";
import { requireScope } from "@/lib/qrouter/scopes";
import { publicEncoding, slimTranspilation } from "@/lib/qrouter/encoding";
import { publicTranspilation } from "@/lib/qrouter/transpiler";
import { createJobSchema } from "@/lib/qrouter/validation";

export const dynamic = "force-dynamic";

const adviceSchema = createJobSchema.extend({
  question: z.string().trim().max(600).optional(),
});

function publicCandidates(decision: ReturnType<typeof routeCircuit>, figures: Record<string, MachineFigures>) {
  return decision.candidates.slice(0, 6).map((candidate) => ({
    backend: {
      id: candidate.backend.id,
      displayName: candidate.backend.displayName,
      provider: candidate.backend.provider,
      kind: candidate.backend.kind,
      queue: queueText(figures[candidate.backend.id]),
      twoQubitAccuracy: figures[candidate.backend.id]?.accuracy ?? null,
    },
    compatible: candidate.compatible,
    rejectionReasons: candidate.rejectionReasons,
    score: candidate.score,
    estimatedProviderCost: candidate.estimatedProviderCost,
    estimatedTotalCost: candidate.estimatedTotalCost,
    pricingEvidence: candidate.pricingEvidence,
    paretoOptimal: candidate.paretoOptimal,
    quoteBinding: candidate.quoteBinding,
    compiled: candidate.compiled,
  }));
}

function deterministicAdvice(
  decision: Awaited<ReturnType<typeof prepareExecution>>["decision"],
  quote: Awaited<ReturnType<typeof prepareExecution>>["quote"],
) {
  return [
    `- Recommended ${decision.selected.displayName} using the ${decision.mode} policy.`,
    `- Total reservation: $${quote.total.toFixed(6)}; provider attempt budget: $${quote.providerCost.toFixed(6)}.`,
    `- ${decision.explanation.join(" ")}`,
  ].join("\n");
}

async function explainRoute(prompt: unknown, fallback: string, signal: AbortSignal) {
  const system = [
    "You are the QRouter route advisor.",
    "The workload router has already selected a compiled backend and computed a native-rate estimate.",
    "Use only the supplied JSON, never change the selected backend or invent prices.",
    "Keep the response under 180 words with short bullets. Distinguish compiled artifact checks, pricing estimates, and measured results. Never claim quantum advantage or guaranteed accuracy from catalog fidelity.",
  ].join(" ");
  const warnings: string[] = [];

  if (isGeminiConfigured()) {
    try {
      const result = await generateGeminiText({
        system,
        turns: [{ role: "user", text: JSON.stringify(prompt) }],
        maxOutputTokens: 1_200,
        signal,
      });
      return { advice: result.content, model: result.model, provider: "gemini", usage: result.usage, warnings };
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "Gemini commentary failed.");
    }
  }

  if (isAIInferenceConfigured()) {
    try {
      const result = await createAIChatCompletion({
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(prompt) },
        ],
        signal,
      });
      return {
        advice: result.content,
        model: result.model,
        provider: result.provider,
        upstreamProvider: result.upstreamProvider,
        usage: result.usage,
        warnings,
      };
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "Optional AI commentary failed.");
    }
  }

  return { advice: fallback, model: "qci-engine", provider: "qci-engine", usage: undefined, warnings };
}

/** Model commentary spends the workspace's assistant quota; without quota the engine's own explanation is returned. */
async function meteredExplanation(principal: Principal, prompt: unknown, fallback: string, signal: AbortSignal) {
  if (isGeminiConfigured() || isAIInferenceConfigured()) {
    const quota = await consumeAssistantQuota(principal);
    if (!quota.allowed) {
      return {
        advice: fallback,
        model: "qci-engine",
        provider: "qci-engine",
        upstreamProvider: undefined,
        usage: undefined,
        warnings: [`Assistant quota reached; AI commentary resumes in about ${quota.resetMinutes} min.`],
      };
    }
  }
  const commentary = await explainRoute(prompt, fallback, signal);
  if (commentary.provider !== "qci-engine") {
    const usage = commentary.usage as { totalTokens?: number; total_tokens?: number } | undefined;
    await recordAssistantTokens(principal, usage?.totalTokens ?? usage?.total_tokens ?? Math.ceil((JSON.stringify(prompt).length + commentary.advice.length) / 4));
  }
  return commentary;
}

export async function POST(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:write");
    const parsed = adviceSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: { type: "invalid_request", message: "The request body is invalid.", details: parsed.error.flatten() } }, { status: 400 });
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
    const candidates = publicCandidates(decision, await liveFigures(decision.candidates.map((c) => c.backend)));

    const prompt = {
      analysis: {
        qubits: analysis.qubits,
        classicalBits: analysis.classicalBits,
        depth: analysis.depth,
        gates: analysis.gates,
        twoQubitGates: analysis.twoQubitGates,
        complexity: analysis.complexity,
        gateCounts: analysis.gateCounts,
      },
      routing: {
        selected: decision.selected.id,
        mode: decision.mode,
        explanation: decision.explanation,
        candidates,
      },
      quote,
      qci: null,
      transpilation: slimTranspilation(publicTranspilation(prepared.transpilation)),
      question: input.question ?? "Explain the selected route, the main tradeoff, and one practical optimization to try next.",
    };

    const commentary = await meteredExplanation(principal, prompt, deterministicAdvice(decision, quote), request.signal);

    return NextResponse.json({
      advice: commentary.advice,
      advice_source: commentary.provider,
      model: commentary.model,
      inference_provider: commentary.provider,
      upstream_provider: commentary.upstreamProvider,
      usage: commentary.usage,
      commentary_warnings: commentary.warnings.length ? commentary.warnings : undefined,
      qci: prompt.qci,
      transpilation: prompt.transpilation,
      analysis: prompt.analysis,
      decision: {
        selected: {
          id: decision.selected.id,
          displayName: decision.selected.displayName,
          provider: decision.selected.provider,
          kind: decision.selected.kind,
        },
        explanation: decision.explanation,
        candidates,
        encoding: decision.encoding ? publicEncoding(decision.encoding) : decision.encoding,
      },
      encoding: publicEncoding(prepared.encoding),
      quote,
    });
  } catch (error) {
    return apiError(error);
  }
}
