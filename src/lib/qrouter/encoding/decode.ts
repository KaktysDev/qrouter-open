/**
 * Typed result decode (§5.10, C1.2). Source bit order is recorded, then
 * normalised to the platform convention q0_right. Registers stay bounded.
 * Quasi-probabilities are never clipped. Synthesised counts are labelled.
 */

import type { NormalizedResult } from "../results";
import { PLATFORM_BIT_ORDER, RES_SCHEMA } from "./types";
import type { BitOrder, DecodeMap, ResultCoordinates, ResultData, ResultKeyEncoding, ResultSet, SyntheticFlag } from "./types";

const DECODER_VERSION = "qee-decode-1.1.0";

function numericMap(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.length || entries.some(([, item]) => typeof item !== "number" || !Number.isFinite(item))) return null;
  return Object.fromEntries(entries) as Record<string, number>;
}

function isBinary(value: string) {
  return /^[01]+$/.test(value);
}

function integerToBits(value: string, width: number) {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid decimal result key "${value}".`);
  // BigInt avoids loss of measured bits above Number.MAX_SAFE_INTEGER.
  return BigInt(value).toString(2).padStart(width, "0");
}

export function normalizeBitOrder(bits: string, source: BitOrder, target: BitOrder = PLATFORM_BIT_ORDER) {
  if (source === target) return bits;
  return [...bits].reverse().join("");
}

function padBits(bits: string, width: number) {
  return bits.padStart(width, "0");
}

function keyWidth(keys: string[], fallback: number) {
  return Math.max(fallback, ...keys.map((key) => {
    const fields = key.trim().split(/\s+/);
    if (fields.length > 1) return fields.reduce((sum, field) => sum + field.length, 0);
    if (/^\d+$/.test(key) && !isBinary(key)) return Number(key).toString(2).length;
    return key.replace(/[|>]/g, "").length;
  }), 1);
}

export function rewriteStates(
  values: Record<string, number>,
  sourceOrder: BitOrder,
  width: number,
  keyEncoding: ResultKeyEncoding = "binary",
): { map: Record<string, number>; registersPreserved: boolean } {
  const registersPreserved = Object.keys(values).some((key) => /\s/.test(key));
  const map: Record<string, number> = {};
  for (const [state, value] of Object.entries(values)) {
    if (registersPreserved) {
      const fields = state.trim().split(/\s+/).map((field) => {
        const clean = field.replace(/[|>]/g, "");
        const bits = keyEncoding === "decimal" || (/^\d+$/.test(clean) && !isBinary(clean)) ? integerToBits(clean, clean.length) : clean;
        return normalizeBitOrder(bits, sourceOrder);
      });
      const key = fields.join(" ");
      map[key] = (map[key] ?? 0) + value;
      continue;
    }
    const clean = state.replace(/[|>]/g, "");
    const bits = keyEncoding === "decimal" || (/^\d+$/.test(clean) && !isBinary(clean))
      ? integerToBits(clean, width)
      : padBits(clean, width);
    const key = normalizeBitOrder(bits, sourceOrder);
    map[key] = (map[key] ?? 0) + value;
  }
  return { map, registersPreserved };
}

/** Amazon Braket returns one row of 0s and 1s per shot, in `measuredQubits` order. */
function countShots(rows: unknown): Record<string, number> | null {
  if (!Array.isArray(rows) || !rows.length) return null;
  if (!rows.every((row) => Array.isArray(row) && row.length && row.every((bit) => bit === 0 || bit === 1))) return null;
  const counts: Record<string, number> = {};
  for (const row of rows as number[][]) counts[row.join("")] = (counts[row.join("")] ?? 0) + 1;
  return counts;
}

function applyLayout(bits: string, decodeMap: DecodeMap | undefined) {
  if (!decodeMap?.layout) return { bits, applied: false };
  const physicalToLogical: Record<number, number> = {};
  for (const [logical, physical] of Object.entries(decodeMap.layout.logical_to_physical)) {
    physicalToLogical[Number(physical)] = Number(logical);
  }
  const permutation = decodeMap.layout.routing_permutation;
  const chars = [...bits];
  const width = chars.length;
  const logical = Array.from({ length: width }, () => "0");
  const claimed = new Set(Object.values(physicalToLogical));
  for (let physical = 0; physical < width; physical += 1) {
    const routed = permutation?.[physical] ?? physical;
    const mapped = physicalToLogical[routed] ?? physicalToLogical[physical];
    // An idle machine qubit keeps its own position, unless a circuit qubit belongs there.
    const qubit = mapped ?? (claimed.has(physical) ? -1 : physical);
    if (qubit >= 0 && qubit < width) logical[width - 1 - qubit] = chars[width - 1 - physical];
  }
  return { bits: logical.join(""), applied: true };
}

function applyMeasurementMap(bits: string, decodeMap: DecodeMap | undefined) {
  if (!decodeMap?.measurement_map.length) return bits;
  const clWidth = decodeMap.registers.reduce((sum, register) => sum + register.width, 0) || bits.length;
  const clbits = Array.from({ length: clWidth }, () => "0");
  for (const { qubit, clbit } of decodeMap.measurement_map) {
    const from = bits.length - 1 - qubit;
    if (from >= 0 && from < bits.length && clbit >= 0 && clbit < clWidth) {
      clbits[clWidth - 1 - clbit] = bits[from];
    }
  }
  return clbits.join("");
}

export function largestRemainderCounts(probabilities: Record<string, number>, shots: number) {
  if (!Number.isSafeInteger(shots) || shots < 0) throw new Error("Synthetic counts require a non-negative integer shot count.");
  const total = Object.values(probabilities).reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total) || Math.abs(total - 1) > 1e-6 || Object.values(probabilities).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error("Synthetic counts require a normalized probability distribution.");
  }
  const entries = Object.entries(probabilities).map(([state, probability]) => {
    const exact = probability / total * shots;
    return { state, count: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let remaining = shots - entries.reduce((sum, item) => sum + item.count, 0);
  entries.sort((a, b) => b.remainder - a.remainder);
  for (let index = 0; remaining > 0 && entries.length; index = (index + 1) % entries.length, remaining -= 1) {
    entries[index].count += 1;
  }
  return Object.fromEntries(entries.map(({ state, count }) => [state, count]));
}

export function decodeProviderResult(input: {
  backendId: string;
  raw: Record<string, unknown> | undefined;
  expectedShots: number;
  decodeMap?: DecodeMap;
  bundleId?: string;
}): ResultSet {
  const payload = input.raw ?? {};
  const metadata = payload.metadata && typeof payload.metadata === "object" ? payload.metadata as Record<string, unknown> : {};
  const coordinates: ResultCoordinates = metadata.result_coordinates === "classical" || metadata.result_coordinates === "logical_qubits" || metadata.result_coordinates === "physical_qubits"
    ? metadata.result_coordinates
    : input.decodeMap?.result_coordinates ?? (input.backendId.startsWith("ionq") || input.backendId.startsWith("qi-") ? "physical_qubits" : "classical");
  const sourceOrder: BitOrder = metadata.bit_order === "q0_left" || metadata.bit_order === "q0_right"
    ? metadata.bit_order
    : input.decodeMap?.bit_order ?? "q0_right";
  const keyEncoding: ResultKeyEncoding = metadata.key_encoding === "decimal" || metadata.key_encoding === "binary" ? metadata.key_encoding : input.decodeMap?.key_encoding ?? "binary";
  const measuredQubits = Array.isArray(payload.measuredQubits) && payload.measuredQubits.every((value) => Number.isSafeInteger(value) && value >= 0)
    ? payload.measuredQubits as number[] : null;
  const registerMaps = payload.registers && typeof payload.registers === "object" && !Array.isArray(payload.registers)
    ? Object.entries(payload.registers as Record<string, unknown>)
      .map(([name, value]) => ({ name, map: numericMap(value) }))
      .filter((item): item is { name: string; map: Record<string, number> } => item.map !== null)
    : [];
  const countsSource = numericMap(payload.counts) ?? numericMap(payload.measurementCounts) ?? countShots(payload.measurements)
    ?? (registerMaps.length === 1 ? registerMaps[0].map : null);
  const probabilitySource = numericMap(payload.probabilities)
    ?? numericMap(payload.measurementProbabilities)
    ?? null;
  const quasiSource = numericMap(payload.quasiDistribution)
    ?? (Array.isArray(payload.quasi_dists) ? numericMap(payload.quasi_dists[0]) : null);
  const synthetic: SyntheticFlag[] = [];
  const data: ResultData[] = [];
  const classicalWidth = input.decodeMap?.registers.reduce((sum, register) => sum + register.width, 0) ?? 0;
  const physicalWidth = Math.max(0, ...Object.values(input.decodeMap?.layout?.logical_to_physical ?? {}).map((value) => value + 1), ...(input.decodeMap?.measurement_map ?? []).map((value) => value.qubit + 1));
  const width = keyWidth([
    ...Object.keys(countsSource ?? {}),
    ...Object.keys(probabilitySource ?? {}),
    ...Object.keys(quasiSource ?? {}),
  ], coordinates === "classical" ? classicalWidth : measuredQubits?.length ?? physicalWidth);
  let layoutApplied = false;
  let measurementApplied = false;

  const remap = (values: Record<string, number>, registerWidth?: number) => {
    const rewritten = rewriteStates(values, sourceOrder, registerWidth ?? width, keyEncoding);
    // Provider classical memory is already expressed in destination classical bits.
    // Applying qubit layout or measurement assignments here would map it twice.
    if (coordinates === "classical" || registerWidth !== undefined) return rewritten.map;
    const next: Record<string, number> = {};
    for (const [state, value] of Object.entries(rewritten.map)) {
      if (/\s/.test(state)) throw new Error("Qubit-coordinate histograms cannot contain classical register fields.");
      let bits = state;
      if (measuredQubits) {
        const expanded = Array.from({ length: Math.max(physicalWidth, ...measuredQubits.map((q) => q + 1)) }, () => "0");
        measuredQubits.forEach((qubit, index) => { expanded[expanded.length - 1 - qubit] = state[state.length - 1 - index] ?? "0"; });
        bits = expanded.join("");
      }
      const laid = coordinates === "physical_qubits" ? applyLayout(bits, input.decodeMap) : { bits, applied: false };
      layoutApplied ||= laid.applied;
      measurementApplied ||= Boolean(input.decodeMap?.measurement_map.length);
      const measured = applyMeasurementMap(laid.bits, input.decodeMap);
      next[measured] = (next[measured] ?? 0) + value;
    }
    return next;
  };

  if (quasiSource) {
    const quasi = remap(quasiSource);
    data.push({
      type: "quasi",
      register: input.decodeMap?.registers.map((register) => register.name).join(",") || "meas",
      quasi,
      mitigation: typeof payload.mitigation === "string" ? payload.mitigation : "unspecified",
    });
  }

  const probabilities = probabilitySource ? remap(probabilitySource) : null;
  if (probabilities) {
    data.push({
      type: "probabilities",
      register: input.decodeMap?.registers.map((register) => register.name).join(",") || "meas",
      probabilities,
    });
  }

  let counts = countsSource ? remap(countsSource) : null;
  const shots = Number(payload.shots) > 0
    ? Number(payload.shots)
    : counts
      ? Object.values(counts).reduce((sum, count) => sum + count, 0)
      : input.expectedShots;

  if (!counts && probabilities && Object.values(probabilities).every((value) => value >= 0)
    && Math.abs(Object.values(probabilities).reduce((sum, value) => sum + value, 0) - 1) <= 1e-6) {
    counts = largestRemainderCounts(probabilities, shots);
    synthetic.push({ field: "counts", reason: "derived_from_probabilities", method: "largest_remainder" });
  }

  if (counts) {
    data.push({
      type: "counts",
      register: input.decodeMap?.registers.map((register) => register.name).join(",") || (registerMaps[0]?.name ?? "meas"),
      shots,
      counts,
    });
  }

  if (registerMaps.length > 1) {
    for (const { name, map } of registerMaps) {
      data.push({
        type: "counts",
        register: name,
        shots,
        counts: remap(map, input.decodeMap?.registers.find((register) => register.name === name)?.width ?? keyWidth(Object.keys(map), 1)),
      });
    }
  }

  return {
    schema_version: RES_SCHEMA,
    bundle_id: input.bundleId ?? "",
    backend_id: input.backendId,
    data,
    provenance: {
      decoder_version: DECODER_VERSION,
      bit_order: PLATFORM_BIT_ORDER,
      source_bit_order: sourceOrder,
      layout_applied: layoutApplied,
      result_coordinates: coordinates,
      measurement_map_applied: measurementApplied,
      synthetic,
    },
    raw: payload,
  };
}

export function resultSetToNormalized(result: ResultSet, expectedShots: number): NormalizedResult {
  const counts = result.data.find((item): item is Extract<ResultData, { type: "counts" }> => item.type === "counts");
  const probabilities = result.data.find((item): item is Extract<ResultData, { type: "probabilities" }> => item.type === "probabilities");
  const quasi = result.data.find((item): item is Extract<ResultData, { type: "quasi" }> => item.type === "quasi");
  const shots = counts?.shots ?? expectedShots;
  return {
    counts: counts?.counts ?? {},
    probabilities: probabilities?.probabilities ?? {},
    shots,
    backend: result.backend_id,
    metadata: {
      normalized: true,
      bit_order: result.provenance.bit_order,
      source_bit_order: result.provenance.source_bit_order,
      layout_applied: result.provenance.layout_applied,
      synthetic: result.provenance.synthetic,
      result_coordinates: result.provenance.result_coordinates,
      measurement_map_applied: result.provenance.measurement_map_applied,
      registers: Object.fromEntries(result.data.filter((item): item is Extract<ResultData, { type: "counts" }> => item.type === "counts").map((item) => [item.register, item.counts])),
      ...(quasi ? { quasi: quasi.quasi, mitigation: quasi.mitigation } : {}),
      result_set: { schema_version: result.schema_version, bundle_id: result.bundle_id, types: result.data.map((item) => item.type) },
    },
  };
}
