import { assertLocalSimulationLimit, CircuitValidationError } from "./analyze";
import { createCircuit, parserMessages } from "./circuit";
import type { CircuitAnalysis } from "./types";
import { forEngine } from "./dialects";

export interface SimulationResult {
  counts: Record<string, number>;
  probabilities: Record<string, number>;
  shots: number;
  backend: "qci-aer-gpu";
  executionMs: number;
  metadata: { engine: string; qubits: number; depth: number; result_coordinates: "logical_qubits"; bit_order: "q0_right"; key_encoding: "binary" };
}

/** Compute allowed for one in-process run; job handlers have 60 seconds in total. */
export const SIMULATION_LIMITS = {
  estimatedMs: 30_000,
  /** Backstop for hardware slower than the estimate assumes. */
  wallClockMs: 40_000,
  /** Non-zero state amplitudes; 2^20 peaks at roughly 600 MB. */
  amplitudes: 2 ** 20,
  outcomes: 2 ** 17,
} as const;

// Costs of the quantum-circuit engine in nanoseconds, measured and rounded up.
/** The engine visits every basis state of the other wires for each matrix entry it can reach. */
const LOOKUP_NS = 24;
/** One amplitude moved by an entry equal to 1, or multiplied by any other entry. */
const COPY_NS = 150;
const MULTIPLY_NS = 1_400;
/** One amplitude, for the first measurement after a gate and for each further one. */
const COLLAPSE_NS = 800;
const MEASURE_NS = 40;
const GATE_NS = 6_000;
/** Parameters are evaluated again every time their gate is applied. */
const PARAMETER_NS = 40_000;
const CONDITION_BIT_NS = 2;
/** One grid cell of the search a trailing measurement makes for later gates. */
const SEARCH_NS = 5;
const RERUN_NS = 100_000;

// Engine gates with one entry per matrix column. All other gates have two.
const DIAGONAL_GATES = new Set(["id", "z", "r2", "r4", "r8", "rz", "u1", "s", "t", "sdg", "tdg", "vz", "cz", "zz", "cr2", "cr4", "cr8", "crz", "cu1", "cs", "ct", "csdg", "ctdg"]);
const PERMUTATION_GATES = new Set(["x", "y", "gpi", "cx", "cy", "swap", "iswap", "ccx", "cswap"]);
/** Gates whose entries are all 1, so amplitudes are moved without arithmetic. */
const COPYING_GATES = new Set(["id", "x", "cx", "ccx", "swap", "cswap"]);

export type Operation = { name: string; wires: number[]; parameters?: number; conditionBits?: number };

/** Which wires can be 1 after the gate, given which could be before it. */
function reach(name: string, wires: number[], ones: Set<number>) {
  if (DIAGONAL_GATES.has(name)) return;
  const [first, second, third] = wires;
  const set = (...targets: number[]) => targets.forEach((wire) => ones.add(wire));
  if (name === "cx" || name === "cy") { if (ones.has(first)) set(second); }
  else if (name === "ccx") { if (ones.has(first) && ones.has(second)) set(third); }
  else if (name === "swap" || name === "iswap") { if (ones.has(first) || ones.has(second)) set(first, second); }
  else if (name === "cswap") { if (ones.has(first) && (ones.has(second) || ones.has(third))) set(second, third); }
  else set(...wires);
}

/** Upper estimate of the work one run of `operations` takes. */
export function estimateSimulation(operations: Operation[], qubits: number) {
  const ones = new Set<number>();
  let lastGate = operations.length - 1;
  while (lastGate >= 0 && (operations[lastGate].name === "measure" || operations[lastGate].name === "barrier")) lastGate -= 1;
  let superpositions = 0;
  let amplitudes = 1;
  let peak = 1;
  let collapsed = false;
  let nanoseconds = 0;
  operations.forEach(({ name, wires, parameters = 0, conditionBits = 0 }, index) => {
    if (name === "barrier") return;
    nanoseconds += GATE_NS + parameters * PARAMETER_NS + conditionBits * CONDITION_BIT_NS;
    if (name === "measure") {
      nanoseconds += amplitudes * (collapsed ? MEASURE_NS : COLLAPSE_NS);
      // With no gate left, the engine searches the rest of the circuit for one.
      if (index > lastGate) nanoseconds += (operations.length - index) * qubits * SEARCH_NS;
      collapsed = true;
      return;
    }
    collapsed = false;
    if (name === "reset") {
      nanoseconds += amplitudes * COLLAPSE_NS;
      return;
    }
    const dense = !DIAGONAL_GATES.has(name) && !PERMUTATION_GATES.has(name);
    const entries = dense ? 2 : 1;
    const columns = 2 ** wires.filter((wire) => ones.has(wire)).length;
    nanoseconds += columns * entries * 2 ** Math.max(0, qubits - wires.length) * LOOKUP_NS;
    nanoseconds += amplitudes * entries * (COPYING_GATES.has(name) ? COPY_NS : MULTIPLY_NS);
    if (dense) superpositions += 1;
    reach(name, wires, ones);
    amplitudes = 2 ** Math.min(superpositions, ones.size);
    peak = Math.max(peak, amplitudes);
  });
  return { amplitudes: peak, milliseconds: nanoseconds / 1e6 };
}

type Cell = { id: string; name: string; connector: number; options?: { params?: Record<string, unknown>; condition?: { creg?: string } } } | null | undefined;

type Engine = {
  numQubits: number;
  measureResetsQubit?: boolean;
  state: Record<string, number | { re: number; im: number }>;
  applyGate(...args: unknown[]): unknown;
  gotClassicalControl(): boolean;
  gotMidCircuitMeasurement(): boolean;
  save(decompose: boolean): { gates: Cell[][]; cregs: Record<string, unknown[]> };
};

/** The basic gates the engine will execute, with custom gate calls expanded. */
function operationsOf(engine: Engine) {
  const { gates, cregs } = engine.save(true);
  const columns = gates.reduce((most, row) => Math.max(most, row?.length ?? 0), 0);
  const operations: Operation[] = [];
  for (let column = 0; column < columns; column += 1) {
    const placed = new Map<string, Operation>();
    for (let wire = 0; wire < gates.length; wire += 1) {
      const cell = gates[wire]?.[column];
      if (!cell) continue;
      let operation = placed.get(cell.id);
      if (!operation) {
        const creg = cell.options?.condition?.creg;
        operation = { name: cell.name, wires: [], parameters: Object.keys(cell.options?.params ?? {}).length, conditionBits: creg ? cregs[creg]?.length ?? 0 : 0 };
        placed.set(cell.id, operation);
        operations.push(operation);
      }
      operation.wires[cell.connector] = wire;
    }
  }
  return operations;
}

const tooExpensive = (reason: string) => new CircuitValidationError(
  `This circuit is too large for the built-in simulator: ${reason}. Reduce the qubits, gates or shots, or choose another backend.`,
);

/** Samples the final state. Cost grows with occupied states plus shots, not their product. */
function sample(circuit: Engine, shots: number) {
  const states: number[] = [];
  const cumulative: number[] = [];
  let total = 0;
  for (const key in circuit.state) {
    const amplitude = circuit.state[key];
    const chance = typeof amplitude === "number" ? amplitude * amplitude : amplitude.re * amplitude.re + amplitude.im * amplitude.im;
    if (chance < 5e-15) continue;
    total += chance;
    states.push(Number(key));
    cumulative.push(total);
  }
  const hits = new Uint32Array(states.length);
  for (let shot = 0; shot < shots; shot += 1) {
    const target = Math.random() * total;
    let low = 0;
    let high = states.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (cumulative[middle] > target) high = middle;
      else low = middle + 1;
    }
    hits[low] += 1;
  }
  const counts: Record<string, number> = {};
  let outcomes = 0;
  for (let index = 0; index < states.length; index += 1) {
    if (!hits[index]) continue;
    outcomes += 1;
    if (outcomes > SIMULATION_LIMITS.outcomes) throw tooExpensive(`the result would hold more than ${SIMULATION_LIMITS.outcomes.toLocaleString("en-US")} distinct outcomes`);
    counts[states[index].toString(2).padStart(circuit.numQubits, "0")] = hits[index];
  }
  return counts;
}

/** Loads the circuit and refuses work that would not finish, without running it. */
function prepare(analysis: CircuitAnalysis, shots: number) {
  assertLocalSimulationLimit(analysis);
  // Programs with inputs or timing keep their OpenQASM 3 text, which this cannot read.
  if (/^\s*OPENQASM\s+3/i.test(analysis.normalizedQasm2)) {
    throw new Error("The simulator cannot run this OpenQASM 3 program yet. Replace input parameters with numbers and remove timing statements.");
  }
  const circuit = createCircuit();
  let errors: unknown[] = [];
  circuit.importQASM(forEngine(analysis.normalizedQasm2), (value: unknown) => {
    if (Array.isArray(value)) errors = value;
    else if (value) errors = [value];
  }, false);
  if (errors.length) throw new Error(`Simulator transpilation failed: ${parserMessages(errors).join(", ")}`);

  const engine = circuit as unknown as Engine;
  // A compiled payload can be wider than the circuit that was quoted.
  assertLocalSimulationLimit({ ...analysis, qubits: engine.numQubits });
  // Measurements followed by further gates force the engine to replay the circuit for every shot.
  const replay = Boolean(engine.measureResetsQubit || engine.gotClassicalControl() || engine.gotMidCircuitMeasurement());
  const estimate = estimateSimulation(operationsOf(engine), engine.numQubits);
  if (estimate.amplitudes > SIMULATION_LIMITS.amplitudes) {
    throw tooExpensive(`it may need ${estimate.amplitudes.toLocaleString("en-US")} state amplitudes, above the ${SIMULATION_LIMITS.amplitudes.toLocaleString("en-US")} limit`);
  }
  // A replayed shot also pays for the engine's own setup and for reading out the state.
  const estimatedMs = replay
    ? shots * (estimate.milliseconds + (RERUN_NS + estimate.amplitudes * COLLAPSE_NS) / 1e6)
    : estimate.milliseconds;
  if (estimatedMs > SIMULATION_LIMITS.estimatedMs) {
    throw tooExpensive(`it needs about ${Math.ceil(estimatedMs / 1000).toLocaleString("en-US")} s of compute${replay ? " (it is replayed for every shot)" : ""}, above the ${SIMULATION_LIMITS.estimatedMs / 1000} s limit`);
  }
  return { circuit, engine, replay };
}

/** The checks `simulateCircuit` makes before running, for use while quoting. */
export function assertSimulable(analysis: CircuitAnalysis, shots: number) {
  prepare(analysis, shots);
}

export function simulateCircuit(analysis: CircuitAnalysis, shots: number): SimulationResult {
  const started = performance.now();
  const { circuit, engine, replay } = prepare(analysis, shots);

  const deadline = started + SIMULATION_LIMITS.wallClockMs;
  const applyGate = engine.applyGate;
  engine.applyGate = function (...args) {
    if (performance.now() > deadline) throw tooExpensive("it ran past the time limit");
    return applyGate.apply(this, args);
  };

  circuit.run();
  const counts = replay ? circuit.measureAllMultishot(shots) as Record<string, number> : sample(engine, shots);
  const probabilities = Object.fromEntries(Object.entries(counts).map(([state, count]) => [state, count / shots]));
  return {
    counts, probabilities, shots, backend: "qci-aer-gpu",
    executionMs: Math.round((performance.now() - started) * 100) / 100,
    metadata: { engine: "quantum-circuit state vector", qubits: analysis.qubits, depth: analysis.depth, result_coordinates: "logical_qubits", bit_order: "q0_right", key_encoding: "binary" },
  };
}
