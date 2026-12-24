import { isGeminiConfigured } from "@/lib/ai/gemini";
import { isAIInferenceConfigured } from "@/lib/ai/inference";
import { consumeNarrativeQuota, recordAssistantTokens } from "@/lib/ai/limits";
import type { Principal } from "@/lib/qrouter/auth";
import {
  aiPayloadFrom,
  deterministicNarrative,
  generateReportNarrative,
  getCachedNarrative,
  type JobReportContext,
} from "@/lib/qrouter/report";

/**
 * Fills in `context.narrative`. A model writes it only when the job has stored
 * results and the workspace has budget for it; otherwise it is the engine's
 * own summary. `overQuota` marks a stand-in that should not be cached.
 */
export async function addReportNarrative(input: {
  principal: Principal;
  context: JobReportContext;
  cacheKey: string;
  signal?: AbortSignal;
  /** The caller has already counted this request as an assistant message. */
  counted?: boolean;
}): Promise<{ overQuota: boolean }> {
  const { principal, context, cacheKey, signal } = input;
  const engineSummary = () => ({
    text: deterministicNarrative(context),
    source: "qci-engine" as const,
    model: "qci-engine",
    generatedAt: new Date().toISOString(),
    resultHash: context.hash,
  });

  const cached = getCachedNarrative(cacheKey);
  if (cached && cached.resultHash === context.hash) {
    context.narrative = cached;
    return { overQuota: false };
  }
  if (!context.analytics.available || !(isGeminiConfigured() || isAIInferenceConfigured())) {
    context.narrative = engineSummary();
    return { overQuota: false };
  }
  if (!input.counted && !(await consumeNarrativeQuota(principal))) {
    context.narrative = engineSummary();
    return { overQuota: true };
  }
  context.narrative = await generateReportNarrative(context, cacheKey, signal);
  // Only a message someone sent counts towards the assistant's token budget.
  if (input.counted && context.narrative.source !== "qci-engine") {
    await recordAssistantTokens(principal, Math.ceil((JSON.stringify(aiPayloadFrom(context)).length + context.narrative.text.length) / 4));
  }
  return { overQuota: false };
}
