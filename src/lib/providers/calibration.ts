// How a maker's calibration figures become the one two-qubit accuracy we use:
// the typical qubit pair, never the best one, and only while the reading is fresh.

/** Calibration drifts daily, so a reading older than this is not current. */
export const ACCURACY_DAYS = 7;
export const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

const fidelity = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface BraketCalibration {
  paradigm?: { qubitCount?: unknown };
  service?: { updatedAt?: string };
  standardized?: {
    updatedAt?: string;
    twoQubitProperties?: Record<string, { twoQubitGateFidelity?: Array<{ gateName?: string; fidelity?: unknown }> }>;
    twoQubitGateFidelity?: Array<{ fidelity?: unknown }>;
  };
  provider?: { properties?: { updated_at?: string; mean_two_qubit_gate_fidelity?: { value?: unknown } } };
}

/** Two-qubit gate accuracy from a device's AWS calibration data, or null. */
export function braketAccuracy(doc: BraketCalibration, since: string): number | null {
  // A calibration with no date, or an old one, is not shown as current.
  const dated = doc.standardized?.updatedAt ?? doc.provider?.properties?.updated_at ?? doc.service?.updatedAt;
  if (typeof dated !== "string" || dated.slice(0, 10) < since) return null;
  // The documents are parsed JSON, so a list may be missing or not a list at all.
  const list = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  // Listed per qubit pair (IQM). CZ is the native gate; other entries measure something else.
  const perPair = Object.values(doc.standardized?.twoQubitProperties ?? {}).flatMap((pair) =>
    list(pair?.twoQubitGateFidelity)
      .filter((g) => g?.gateName?.toLowerCase() === "cz")
      .map((g) => g.fidelity)
      .filter(fidelity),
  );
  if (perPair.length) return median(perPair);
  // Listed once for the whole device (trapped ions).
  const whole = list(doc.standardized?.twoQubitGateFidelity).map((g) => g?.fidelity).filter(fidelity);
  if (whole.length) return median(whole);
  // AQT also publishes its own average, as a percentage.
  const mean = doc.provider?.properties?.mean_two_qubit_gate_fidelity?.value;
  return typeof mean === "number" && mean > 50 && mean < 100 ? mean / 100 : null;
}
