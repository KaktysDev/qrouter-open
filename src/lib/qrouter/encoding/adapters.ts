/**
 * Provider adapters (§5.8, Phase 4). Capability profiles are produced here
 * (principle 4). Photonic backends advertise gate + photonic kinds: gate-model
 * OpenQASM is dual-rail encoded for the native-input bridge, never silently
 * dropped. Quantum Inspire encodes to cQASM 1.0.
 */

import { createHash } from "crypto";
import { getBackend } from "../catalog";
import type { Backend, CircuitAnalysis, TranspilationResult } from "../types";
import { buildBundle, verificationFromTranspile } from "./bundle";
import { lruGet, lruSet } from "./cache";
import { measurementMap, registerLayout } from "./frontend";
import { nativeProgramFor, type NativeProgram } from "./native";
import { opIdsFromTokens } from "./ops";
import { qasm2ToQasm3, qasm2ToIonqCircuit } from "./wire";
import { staticProfile } from "./satisfy";
import { satisfies } from "./satisfy";
import type {
  CapabilityProfile,
  DecodeMap,
  ExecutionBundle,
  ExecutionEnvelope,
  GateProgram,
  QuoteBinding,
  Verdict,
} from "./types";
import { EncodingError } from "./types";

export interface EncodingAdapter {
  name: string;
  handles(backend: Backend): boolean;
  profile(backend: Backend): CapabilityProfile;
  validate(env: ExecutionEnvelope, cap: CapabilityProfile): Verdict;
  encode(input: {
    envelope: ExecutionEnvelope;
    backend: Backend;
    analysis: CircuitAnalysis;
    transpilation: TranspilationResult | null;
    capability: CapabilityProfile;
    quoteBinding: QuoteBinding;
  }): ExecutionBundle;
}

function programOf(envelope: ExecutionEnvelope): GateProgram | null {
  const workload = envelope.workload;
  if (workload.kind === "gate" || workload.kind === "dynamic" || workload.kind === "timed") return workload.program;
  return null;
}

const PROFILE_CACHE_MAX = 64;
const profileCache = new Map<string, CapabilityProfile>();

function couplingKey(map?: number[][]) {
  if (!map?.length) return "";
  return createHash("sha256").update(map.map((edge) => edge.join(",")).join(";")).digest("hex").slice(0, 16);
}

function profileKey(backend: Backend, adapterName: string) {
  const qi = adapterName === "quantum-inspire" && process.env.QI_API_KEY ? "qi" : "";
  return [
    backend.id, adapterName, backend.available ? "1" : "0", backend.qubits, backend.connectivity,
    backend.basisGates.join(","), backend.nativeGates.join(","), backend.capabilityNote ?? "", couplingKey(backend.couplingMap), qi,
  ].join("\x1f");
}

export function resetProfileCache() {
  profileCache.clear();
}

function reusedNativeProgram(transpilation: TranspilationResult | null): NativeProgram | null {
  const existing = transpilation?.providerProgram;
  if (typeof existing !== "string") return null;
  try {
    const parsed = JSON.parse(existing) as NativeProgram;
    if (parsed?.format === "cqasm-1.0" || parsed?.format === "photonic-dual-rail") return parsed;
  } catch {
    return null;
  }
  return null;
}

function decodeMapFor(program: GateProgram | null, bitOrder: DecodeMap["bit_order"], layout: DecodeMap["layout"]): DecodeMap {
  return {
    bit_order: bitOrder,
    result_coordinates: "classical",
    key_encoding: "binary",
    registers: program ? registerLayout(program) : [],
    measurement_map: program ? measurementMap(program) : [],
    layout,
    result_types: ["counts", "probabilities"],
  };
}

function layoutFrom(transpilation: TranspilationResult | null): DecodeMap["layout"] {
  const layout = transpilation?.layout;
  if (!layout || typeof layout !== "object") return null;
  const logical = (layout as { logicalToPhysical?: Record<string, number> }).logicalToPhysical;
  const routing = (layout as { routingPermutation?: number[] }).routingPermutation;
  if (!logical) return null;
  return {
    logical_to_physical: Object.fromEntries(Object.entries(logical).map(([key, value]) => [Number(key), Number(value)])),
    routing_permutation: routing ?? [],
  };
}

function metricsFrom(transpilation: TranspilationResult | null, analysis: CircuitAnalysis): ExecutionBundle["metrics"] {
  const source = transpilation?.after;
  return {
    qubits: source?.qubits ?? analysis.qubits,
    depth: source?.depth ?? analysis.depth,
    ops: source?.operations ?? analysis.gateCounts,
    two_qubit_ops: source?.twoQubitGates ?? analysis.twoQubitGates,
  };
}

function compilerOf(transpilation: TranspilationResult | null) {
  return {
    name: transpilation?.compiler ?? "local",
    version: transpilation?.compiler ?? "local",
    optimization_level: transpilation?.optimizationLevel ?? 0,
    seed: transpilation?.seedTranspiler ?? 42,
  };
}

const aer: EncodingAdapter = {
  name: "qci-aer",
  handles: (backend) => backend.id === "qci-aer-gpu" || backend.provider === "qci",
  profile: (backend) => staticProfile(backend, "qci-aer", {
    routable: true,
    routing_note: undefined,
    result_types: ["counts", "probabilities"],
  }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => buildBundle({
    envelope: input.envelope,
    backendId: input.backend.id,
    payload: input.transpilation?.qasm ?? input.analysis.normalizedQasm2,
    mediaType: "text/qasm2",
    decodeMap: decodeMapFor(programOf(input.envelope), "q0_right", layoutFrom(input.transpilation)),
    capability: input.capability,
    compiler: compilerOf(input.transpilation),
    verification: verificationFromTranspile(input.transpilation, input.capability),
    metrics: metricsFrom(input.transpilation, input.analysis),
    quoteBinding: input.quoteBinding,
  }),
};

const ibm: EncodingAdapter = {
  name: "ibm-runtime",
  handles: (backend) => backend.provider === "ibm",
  profile: (backend) => staticProfile(backend, "ibm-runtime", { routable: true }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => {
    // IBM's REST API takes the compiled circuit as OpenQASM 3.
    const payload = input.transpilation?.artifactQasm ?? input.transpilation?.qasm ?? input.analysis.normalizedQasm2;
    return buildBundle({
      envelope: input.envelope,
      backendId: input.backend.id,
      payload,
      mediaType: "text/qasm3",
      decodeMap: decodeMapFor(programOf(input.envelope), "q0_right", layoutFrom(input.transpilation)),
      capability: input.capability,
      compiler: compilerOf(input.transpilation),
      verification: verificationFromTranspile(input.transpilation, input.capability),
      metrics: metricsFrom(input.transpilation, input.analysis),
      quoteBinding: input.quoteBinding,
    });
  },
};

const ionq: EncodingAdapter = {
  name: "ionq-qis",
  handles: (backend) => backend.provider === "ionq",
  profile: (backend) => staticProfile(backend, "ionq-qis", { routable: true }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => {
    const program = programOf(input.envelope);
    const decodeMap = decodeMapFor(program, "q0_right", layoutFrom(input.transpilation));
    if (!decodeMap.measurement_map.length) throw new EncodingError("IonQ encoding refused: the measurement map is empty; a circuit is never submitted without its classical mapping.");
    decodeMap.result_coordinates = "physical_qubits";
    const qasm = input.transpilation?.qasm ?? input.analysis.normalizedQasm2;
    const payload = JSON.stringify({
      qubits: input.transpilation?.after.qubits ?? input.analysis.qubits,
      gateset: "qis",
      circuit: qasm2ToIonqCircuit(qasm),
      measurement_map: decodeMap.measurement_map,
      registers: decodeMap.registers,
    });
    return buildBundle({
      envelope: input.envelope,
      backendId: input.backend.id,
      payload,
      mediaType: "application/vnd.ionq.circuit+json",
      decodeMap,
      capability: input.capability,
      compiler: compilerOf(input.transpilation),
      verification: verificationFromTranspile(input.transpilation, input.capability),
      metrics: metricsFrom(input.transpilation, input.analysis),
      quoteBinding: input.quoteBinding,
    });
  },
};

const braket: EncodingAdapter = {
  name: "aws-braket",
  handles: (backend) => backend.provider === "aws-braket",
  profile: (backend) => staticProfile(backend, "aws-braket", { routable: true }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => buildBundle({
    envelope: input.envelope,
    backendId: input.backend.id,
    payload: JSON.stringify({ braketSchemaHeader: { name: "braket.ir.openqasm.program", version: "1" }, source: qasm2ToQasm3(input.transpilation?.qasm ?? input.analysis.normalizedQasm2) }),
    mediaType: "application/vnd.amazon.braket.openqasm+json",
    decodeMap: { ...decodeMapFor(programOf(input.envelope), "q0_left", layoutFrom(input.transpilation)), result_coordinates: "physical_qubits" },
    capability: input.capability,
    compiler: compilerOf(input.transpilation),
    verification: verificationFromTranspile(input.transpilation, input.capability),
    metrics: metricsFrom(input.transpilation, input.analysis),
    quoteBinding: input.quoteBinding,
  }),
};

const photonic: EncodingAdapter = {
  name: "photonic",
  handles: (backend) => backend.provider === "xanadu" || backend.provider === "quandela",
  profile: (backend) => staticProfile(backend, "photonic", {
    // Gate-model OpenQASM is dual-rail encoded for the contracted native-input
    // bridge. That is not a silent Qiskit-style translation — the payload is an
    // explicit photonic program, and unsupported gates fail closed.
    workload_kinds: ["gate", "photonic"],
    instructions: opIdsFromTokens(backend.basisGates),
    result_types: ["counts", "probabilities", "photon_pattern"],
    routing_note: "gate-model circuits are encoded to a dual-rail native-input IR for the photonic execution bridge",
  }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => {
    const qasm = input.transpilation?.qasm ?? input.analysis.normalizedQasm2;
    const program = reusedNativeProgram(input.transpilation) ?? nativeProgramFor(input.backend, qasm);
    return buildBundle({
      envelope: input.envelope,
      backendId: input.backend.id,
      payload: JSON.stringify(program),
      mediaType: "application/json",
      decodeMap: decodeMapFor(programOf(input.envelope), "q0_right", layoutFrom(input.transpilation)),
      capability: input.capability,
      compiler: compilerOf(input.transpilation),
      verification: verificationFromTranspile(input.transpilation, input.capability),
      metrics: metricsFrom(input.transpilation, input.analysis),
      quoteBinding: input.quoteBinding,
    });
  },
};

const quantumInspire: EncodingAdapter = {
  name: "quantum-inspire",
  handles: (backend) => backend.provider === "quantum-inspire",
  profile: (backend) => staticProfile(backend, "quantum-inspire", {
    routing_note: process.env.QI_API_KEY ? undefined : "Quantum Inspire execution requires QI_API_KEY (optional QI_EXECUTION_URL bridge).",
  }),
  validate: (env, cap) => satisfies(env.requirements, cap),
  encode: (input) => {
    const qasm = input.transpilation?.qasm ?? input.analysis.normalizedQasm2;
    const program = reusedNativeProgram(input.transpilation) ?? nativeProgramFor(input.backend, qasm);
    return buildBundle({
      envelope: input.envelope,
      backendId: input.backend.id,
      payload: program.format === "cqasm-1.0" ? program.source : JSON.stringify(program),
      mediaType: "text/cqasm",
      decodeMap: { ...decodeMapFor(programOf(input.envelope), "q0_right", layoutFrom(input.transpilation)), result_coordinates: "physical_qubits", key_encoding: "decimal" },
      capability: input.capability,
      compiler: compilerOf(input.transpilation),
      verification: verificationFromTranspile(input.transpilation, input.capability),
      metrics: metricsFrom(input.transpilation, input.analysis),
      quoteBinding: input.quoteBinding,
    });
  },
};

const ADAPTERS: EncodingAdapter[] = [aer, ibm, ionq, braket, photonic, quantumInspire];

export function adapterFor(backend: Backend): EncodingAdapter {
  const adapter = ADAPTERS.find((item) => item.handles(backend));
  if (!adapter) throw new EncodingError(`No encoding adapter for backend ${backend.id}.`);
  return adapter;
}

export function profileBackend(backend: Backend): CapabilityProfile {
  const adapter = adapterFor(backend);
  const key = profileKey(backend, adapter.name);
  const hit = lruGet(profileCache, key);
  if (hit) return hit;
  return lruSet(profileCache, key, adapter.profile(backend), PROFILE_CACHE_MAX);
}

export function encodeForBackend(input: {
  envelope: ExecutionEnvelope;
  backend: Backend;
  analysis: CircuitAnalysis;
  transpilation: TranspilationResult | null;
  quoteBinding: QuoteBinding;
}): ExecutionBundle {
  const adapter = adapterFor(input.backend);
  const capability = profileBackend(input.backend);
  const verdict = adapter.validate(input.envelope, capability);
  if (!verdict.ok) {
    throw new EncodingError(
      `Encoder refused ${input.backend.id}: ${verdict.failures.map((failure) => failure.message).join("; ")}`,
      verdict.failures.map((failure) => failure.message),
    );
  }
  return adapter.encode({ ...input, capability });
}

export function advertisedCapabilities(backend: Backend) {
  const profile = profileBackend(backend);
  const catalog = getBackend(backend.id);
  return {
    input_formats: profile.workload_kinds.includes("gate") ? ["openqasm2", "openqasm3"] : [],
    execution: profile.routable ? "async" : "unavailable",
    result: profile.result_types,
    workload_kinds: profile.workload_kinds,
    source: profile.source,
    fingerprint: profile.fingerprint,
    adapter: profile.adapter,
    instructions: profile.instructions.map((item) => item.provider_token),
    routing: {
      encoder: profile.routable ? "implemented" : "unavailable",
      note: profile.routing_note ?? catalog?.capabilityNote,
    },
  };
}
