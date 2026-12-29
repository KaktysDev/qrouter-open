import { createCircuit, parserMessages } from "./circuit";
import { DialectError, expandDialects, forEngine, writtenName } from "./dialects";
import { EncodingError, classifyWorkload, parseGateProgram, sourceMetrics } from "./encoding";
import { guardSource } from "./sourceGuard";
import type { CircuitAnalysis, InputFormat } from "./types";

const MAX_SOURCE_BYTES = 256_000;
const MAX_LOCAL_QUBITS = 30;

export class CircuitValidationError extends Error {
  constructor(message: string, public details: string[] = []) {
    super(message);
    this.name = "CircuitValidationError";
  }
}

/** Statement-scoped: identifiers like `input_state` and comments are not constructs (D12). */
const QASM3_STATEMENT = /^(?:def|defcal|cal|while|for|switch|input|output|duration|stretch)\b/i;

function qasm3NeedsSemanticIr(source: string) {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
  return stripped.split(";").some((statement) => QASM3_STATEMENT.test(statement.trim()));
}

export function toOpenQasm2(source: string, format: InputFormat): string {
  if (format === "openqasm2") return source;

  if (qasm3NeedsSemanticIr(source)) {
    throw new CircuitValidationError(
      "This OpenQASM 3 program uses dynamic or timed constructs. The encoding layer parsed them; execution is gated by backend capability.",
    );
  }

  let qasm = source
    .replace(/OPENQASM\s+3(?:\.0)?\s*;/i, "OPENQASM 2.0;")
    .replace(/include\s+"stdgates\.inc"\s*;/i, 'include "qelib1.inc";')
    .replace(/\bqubit\s*\[(\d+)]\s+(\w+)\s*;/g, "qreg $2[$1];")
    .replace(/\bbit\s*\[(\d+)]\s+(\w+)\s*;/g, "creg $2[$1];")
    // Left alone when the program has a `cnot` or `cx` of its own: the built-in one is meant.
    .replace(/\bcnot\b/g, /\bgate\s+(cnot|cx)\b/.test(source) ? "cnot" : "cx")
    .replace(/(\w+)\s*=\s*measure\s+(\w+)\s*;/g, "measure $2 -> $1;")
    .replace(/(\w+)\[(\d+)]\s*=\s*measure\s+(\w+)\[(\d+)]\s*;/g, "measure $3[$4] -> $1[$2];");

  if (!/include\s+"qelib1\.inc"/.test(qasm)) {
    qasm = qasm.replace(/OPENQASM 2\.0;/, 'OPENQASM 2.0;\ninclude "qelib1.inc";');
  }
  return qasm;
}

/** quantum-circuit expects statement boundaries to also be line boundaries. */
function qasmForParser(source: string) {
  let output = "";
  let quote = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (lineComment) {
      output += character;
      if (character === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      output += character;
      if (character === "*" && next === "/") {
        output += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (!quote && character === "/" && next === "/") {
      output += character + next;
      index += 1;
      lineComment = true;
      continue;
    }
    if (!quote && character === "/" && next === "*") {
      output += character + next;
      index += 1;
      blockComment = true;
      continue;
    }
    if (character === '"' && source[index - 1] !== "\\") quote = !quote;
    output += character;
    if (!quote && character === ";") output += "\n";
  }
  return output;
}

export function analyzeCircuit(source: string, format: InputFormat): CircuitAnalysis {
  if (!source.trim()) throw new CircuitValidationError("Circuit source is required.");
  if (Buffer.byteLength(source, "utf8") > MAX_SOURCE_BYTES) {
    throw new CircuitValidationError("Circuit source exceeds the 256 KB limit.");
  }

  let guarded: string;
  try {
    guarded = guardSource(source);
  } catch (error) {
    if (error instanceof EncodingError) throw new CircuitValidationError(error.message);
    throw error;
  }

  if (format === "openqasm3" && qasm3NeedsSemanticIr(guarded)) {
    try {
      const program = parseGateProgram(guarded, format);
      const kind = classifyWorkload(program);
      const metrics = sourceMetrics(program);
      return {
        ...metrics,
        normalizedQasm2: guarded,
        workloadKind: kind,
      };
    } catch (error) {
      if (error instanceof EncodingError) throw new CircuitValidationError(error.message);
      throw error;
    }
  }

  let normalizedQasm2: string;
  try {
    normalizedQasm2 = expandDialects(toOpenQasm2(guarded, format), (rewritten) => {
      // The compiler service and a later re-analysis hold the rewritten program to the same limits.
      if (Buffer.byteLength(rewritten, "utf8") > MAX_SOURCE_BYTES) {
        throw new DialectError("Circuit is too large: with its own gate definitions rewritten it exceeds the 256 KB limit.");
      }
      guardSource(rewritten);
    });
  } catch (error) {
    if (error instanceof DialectError) throw new CircuitValidationError(error.message);
    throw error;
  }
  const circuit = createCircuit() as ReturnType<typeof createCircuit> & { numQubits: number };
  let parserErrors: unknown[] = [];
  let raw: {
    cregs?: Array<{ len: number }>;
    program?: Array<{ name: string; wires: number[] }>;
  };
  try {
    circuit.importQASM(qasmForParser(forEngine(normalizedQasm2)), (errors: unknown) => {
      if (Array.isArray(errors)) parserErrors = errors;
      else if (errors) parserErrors = [errors];
    }, false);
    if (parserErrors.length) {
      throw new CircuitValidationError("OpenQASM could not be parsed.", parserMessages(parserErrors));
    }
    if (!circuit.numQubits) throw new CircuitValidationError("No quantum register was declared.");
    raw = circuit.exportRaw() as typeof raw;
  } catch (error) {
    if (error instanceof CircuitValidationError) throw error;
    if (error instanceof DialectError) throw new CircuitValidationError(error.message);
    // The parser fails with a plain error on some input it cannot read.
    throw new CircuitValidationError("OpenQASM could not be parsed.");
  }

  const program = raw.program ?? [];
  const gateCounts: Record<string, number> = {};
  let twoQubitGates = 0;
  let measurements = 0;
  for (const operation of program) {
    const name = writtenName(operation.name);
    gateCounts[name] = (gateCounts[name] ?? 0) + 1;
    if (operation.wires.length > 1) twoQubitGates += 1;
    if (operation.name === "measure") measurements += 1;
  }

  const gates = program.filter((operation) => operation.name !== "measure").length;
  const weighted = gates + twoQubitGates * 4 + circuit.numQubits * 2;
  return {
    qubits: circuit.numQubits,
    classicalBits: (raw.cregs ?? []).reduce((sum, register) => sum + register.len, 0),
    depth: circuit.numCols(), gates, twoQubitGates, measurements, gateCounts,
    complexity: weighted < 80 ? "light" : weighted < 500 ? "medium" : "heavy",
    normalizedQasm2,
    workloadKind: "gate",
  };
}

export function assertLocalSimulationLimit(analysis: CircuitAnalysis) {
  if (analysis.qubits > MAX_LOCAL_QUBITS) {
    throw new CircuitValidationError(`Local simulation supports at most ${MAX_LOCAL_QUBITS} qubits.`);
  }
}
