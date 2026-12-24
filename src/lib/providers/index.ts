// Provider registry + aggregate metric pulling.

import type { RawQpuMetrics } from "@/lib/qci/types";
import { logRedactedError, redactSecrets } from "@/lib/security/log";
import { braket } from "./braket";
import { ibm } from "./ibm";
import { ionq } from "./ionq";
import { iqm } from "./iqm";
import { quandela } from "./quandela";
import { quantumInspire } from "./quantumInspire";
import type { ProviderAdapter, ProviderDefinition, ProviderId } from "./types";
import { xanadu } from "./xanadu";

export const PROVIDERS: ProviderAdapter[] = [
  ibm,
  braket,
  ionq,
  iqm,
  xanadu,
  quandela,
  quantumInspire,
];

/** Public, key-free metadata for rendering the Settings page. */
export const PROVIDER_DEFINITIONS: ProviderDefinition[] = PROVIDERS.map(
  ({ id, name, description, docsUrl, keyPlaceholder, covers, fields, testable }) => ({
    id,
    name,
    description,
    docsUrl,
    keyPlaceholder,
    covers,
    fields,
    testable,
  }),
);

export function getProvider(id: string): ProviderAdapter | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export function isProviderId(id: string): id is ProviderId {
  return PROVIDERS.some((p) => p.id === id);
}

/**
 * Pull metrics from every enabled provider that has a key.
 * `keys` maps providerId → decrypted API key.
 *
 * A feed that fails must not stop the others, but it must not vanish either: a
 * missing feed is what lowers coverage, so each one is reported to `onProblem`
 * with the upstream message stripped of credential material.
 */
export async function fetchAllMetrics(
  keys: Record<string, string>,
  date: Date = new Date(),
  onProblem?: (provider: string, detail: string | null) => void,
): Promise<RawQpuMetrics[]> {
  const results = await Promise.all(
    PROVIDERS.map(async (p) => {
      const key = keys[p.id];
      if (!key) return [];
      try {
        const metrics = await p.fetchMetrics(key, date);
        // `null` detail: the call worked but listed nothing to price.
        if (metrics.length === 0) onProblem?.(p.name, null);
        // Stamp the ADAPTER that produced each record. `provider` names the
        // hardware vendor, which is not the same thing: Braket reports IQM
        // machines as provider "IQM", so without this the two feeds covering
        // that hardware are indistinguishable downstream and the merge cannot
        // say which door a number came in by.
        return metrics.map((m) => ({ ...m, feed: p.id }));
      } catch (err) {
        logRedactedError(`[providers] ${p.id} fetch failed`, err);
        const message = err instanceof Error ? err.message : String(err);
        onProblem?.(p.name, redactSecrets(message).replace(/\s+/g, " ").slice(0, 240));
        return [];
      }
    }),
  );
  return results.flat();
}

export type { ProviderAdapter, ProviderDefinition, ProviderId } from "./types";
