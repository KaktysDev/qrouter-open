/**
 * Provider-dialect normalization: rewrites OpenQASM 2 written against any
 * provider's native or extended gate vocabulary (IBM ecr/sx/rzx, IonQ
 * gpi/gpi2/ms in turns, IQM prx, Rigetti cphase/xy/iswap, ...) into a core
 * qelib1 gate set every downstream consumer understands (analysis, local
 * simulation, the Qiskit compiler worker, and per-provider program builders).
 *
 * G5 (tests/encoding.test.ts) proves every lowering rule against a reference
 * operator. State-vector spot checks also live in tests/dialects.test.ts.
 * A comment is not a proof — the CI gate is.
 */

import { createCircuit } from "./circuit";

const PI = Math.PI;

/** Gates passed through untouched. Everything downstream accepts these. */
export const CORE_GATES = new Set([
  "x", "y", "z", "h", "s", "sdg", "t", "tdg",
  "rx", "ry", "rz", "u1", "u2", "u3",
  "cx", "cz", "swap", "ccx", "id",
]);

/** Pure renames applied before decomposition lookup. */
const GATE_ALIASES: Record<string, string> = {
  cnot: "cx",
  toffoli: "ccx",
  si: "sdg",
  ti: "tdg",
  v: "sx",
  vi: "sxdg",
  not: "x",
  p: "u1",
  phase: "u1",
  cp: "cu1",
  cphase: "cu1",
  u: "u3",
};

export class DialectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DialectError";
  }
}

const MAX_EXPRESSION_DEPTH = 128;

const FUNCTIONS: Record<string, (value: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, sqrt: Math.sqrt,
};

const CONSTANTS: Record<string, number> = { tau: 2 * PI, "\u03c4": 2 * PI, euler: Math.E, "\u212f": Math.E, "\u2107": Math.E, e: Math.E };

/**
 * Evaluates a QASM parameter expression: numbers, pi, + - * / ^, parentheses,
 * the OpenQASM functions and constants, and the parameters of the gate being copied.
 */
export function evaluateParam(expression: string, variables?: Map<string, number>): number {
  const input = expression.trim();
  let index = 0;
  let depth = 0;
  const peek = () => input[index];
  const skip = () => { while (index < input.length && /\s/.test(input[index])) index += 1; };
  function parsePrimary(): number {
    depth += 1;
    if (depth > MAX_EXPRESSION_DEPTH) throw new DialectError("Parameter expression is nested too deeply.");
    const value = parseOperand();
    depth -= 1;
    return value;
  }
  function parseOperand(): number {
    skip();
    if (peek() === "(") {
      index += 1;
      const value = parseAddSub();
      skip();
      if (peek() !== ")") throw new DialectError(`Unbalanced parentheses in parameter "${expression}".`);
      index += 1;
      return value;
    }
    if (peek() === "-") { index += 1; return -parsePower(); }
    if (peek() === "+") { index += 1; return parsePower(); }
    const rest = input.slice(index);
    const word = /^[A-Za-z_]\w*/.exec(rest)?.[0];
    const bound = word === undefined ? undefined : variables?.get(word);
    if (bound !== undefined) { index += word!.length; return bound; }
    const apply = word === undefined ? undefined : own(FUNCTIONS, word);
    if (apply) {
      index += word!.length;
      skip();
      if (peek() !== "(") throw new DialectError(`Could not evaluate parameter "${expression}".`);
      return apply(parsePrimary());
    }
    const pi = /^(pi|π)/i.exec(rest);
    if (pi) { index += pi[0].length; return PI; }
    const symbol = word ?? rest[0];
    const constant = symbol === undefined ? undefined : own(CONSTANTS, symbol);
    if (constant !== undefined) { index += symbol.length; return constant; }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) { index += num[0].length; return Number(num[0]); }
    throw new DialectError(`Could not evaluate parameter "${expression}".`);
  }
  function parsePower(): number {
    const base = parsePrimary();
    skip();
    if (peek() !== "^") return base;
    index += 1;
    return base ** parsePower();
  }
  function parseMulDiv(): number {
    let value = parsePower();
    for (;;) {
      skip();
      if (peek() === "*") { index += 1; value *= parsePower(); }
      else if (peek() === "/") { index += 1; value /= parsePower(); }
      else return value;
    }
  }
  function parseAddSub(): number {
    let value = parseMulDiv();
    for (;;) {
      skip();
      if (peek() === "+") { index += 1; value += parseMulDiv(); }
      else if (peek() === "-") { index += 1; value -= parseMulDiv(); }
      else return value;
    }
  }
  const result = parseAddSub();
  skip();
  if (index < input.length) throw new DialectError(`Could not evaluate parameter "${expression}".`);
  if (!Number.isFinite(result)) throw new DialectError(`Parameter "${expression}" is not a finite number.`);
  return result;
}

type Statement = { name: string; params: number[]; args: string[] };
const stmt = (name: string, params: number[], args: string[]): Statement => ({ name, params, args });

/**
 * Decompositions into (recursively) core gates. `a`, `b`, `c` are the qubit
 * arguments in order; params are already evaluated to numbers. IonQ gpi/gpi2/ms
 * parameters are in turns per the IonQ native-gate specification.
 */
const DECOMPOSITIONS: Record<string, (params: number[], args: string[]) => Statement[]> = {
  sx: (_p, [a]) => [stmt("sdg", [], [a]), stmt("h", [], [a]), stmt("sdg", [], [a])],
  sxdg: (_p, [a]) => [stmt("s", [], [a]), stmt("h", [], [a]), stmt("s", [], [a])],
  rzx: ([theta], [a, b]) => [
    stmt("h", [], [b]), stmt("cx", [], [a, b]), stmt("rz", [theta], [b]), stmt("cx", [], [a, b]), stmt("h", [], [b]),
  ],
  ecr: (_p, [a, b]) => [
    stmt("rzx", [PI / 4], [a, b]), stmt("x", [], [a]), stmt("rzx", [-PI / 4], [a, b]),
  ],
  rxx: ([theta], [a, b]) => [
    stmt("h", [], [a]), stmt("h", [], [b]),
    stmt("cx", [], [a, b]), stmt("rz", [theta], [b]), stmt("cx", [], [a, b]),
    stmt("h", [], [a]), stmt("h", [], [b]),
  ],
  ryy: ([theta], [a, b]) => [
    stmt("rx", [PI / 2], [a]), stmt("rx", [PI / 2], [b]),
    stmt("cx", [], [a, b]), stmt("rz", [theta], [b]), stmt("cx", [], [a, b]),
    stmt("rx", [-PI / 2], [a]), stmt("rx", [-PI / 2], [b]),
  ],
  rzz: ([theta], [a, b]) => [stmt("cx", [], [a, b]), stmt("rz", [theta], [b]), stmt("cx", [], [a, b])],
  prx: ([theta, phi], [a]) => [stmt("rz", [-phi], [a]), stmt("rx", [theta], [a]), stmt("rz", [phi], [a])],
  gpi: ([turns], [a]) => {
    const lambda = 2 * PI * turns;
    return [stmt("rz", [-lambda], [a]), stmt("x", [], [a]), stmt("rz", [lambda], [a])];
  },
  gpi2: ([turns], [a]) => {
    const lambda = 2 * PI * turns;
    return [stmt("rz", [-lambda], [a]), stmt("rx", [PI / 2], [a]), stmt("rz", [lambda], [a])];
  },
  ms: (params, [a, b]) => {
    const [phi0, phi1] = params;
    const theta = params.length > 2 ? params[2] : 0.25;
    const l0 = 2 * PI * phi0, l1 = 2 * PI * phi1, lt = 2 * PI * theta;
    return [
      stmt("rz", [-l0], [a]), stmt("rz", [-l1], [b]),
      stmt("rxx", [lt], [a, b]),
      stmt("rz", [l0], [a]), stmt("rz", [l1], [b]),
    ];
  },
  zz: ([turns], [a, b]) => [stmt("rzz", [2 * PI * turns], [a, b])],
  cu1: ([theta], [a, b]) => [
    stmt("u1", [theta / 2], [a]),
    stmt("cx", [], [a, b]), stmt("u1", [-theta / 2], [b]), stmt("cx", [], [a, b]),
    stmt("u1", [theta / 2], [b]),
  ],
  iswap: (_p, [a, b]) => [
    stmt("s", [], [a]), stmt("s", [], [b]), stmt("h", [], [a]),
    stmt("cx", [], [a, b]), stmt("cx", [], [b, a]), stmt("h", [], [b]),
  ],
  xy: ([theta], [a, b]) => [stmt("rxx", [-theta / 2], [a, b]), stmt("ryy", [-theta / 2], [a, b])],
  crz: ([theta], [a, b]) => [
    stmt("rz", [theta / 2], [b]), stmt("cx", [], [a, b]), stmt("rz", [-theta / 2], [b]), stmt("cx", [], [a, b]),
  ],
  cy: (_p, [a, b]) => [stmt("sdg", [], [b]), stmt("cx", [], [a, b]), stmt("s", [], [b])],
  ch: (_p, [a, b]) => [stmt("ry", [PI / 4], [b]), stmt("cx", [], [a, b]), stmt("ry", [-PI / 4], [b])],
  cu3: ([theta, phi, lambda], [a, b]) => [
    stmt("u1", [(lambda + phi) / 2], [a]),
    stmt("u1", [(lambda - phi) / 2], [b]),
    stmt("cx", [], [a, b]),
    stmt("u3", [-theta / 2, 0, -(phi + lambda) / 2], [b]),
    stmt("cx", [], [a, b]),
    stmt("u3", [theta / 2, phi, 0], [b]),
  ],
  csx: (_p, [a, b]) => [stmt("h", [], [b]), stmt("cu1", [PI / 2], [a, b]), stmt("h", [], [b])],
};

/** Qubits and parameters each gate takes; the third number counts optional ones. */
type Signature = [qubits: number, parameters: number, optional?: number];

const SIGNATURES: Record<string, Signature> = {
  x: [1, 0], y: [1, 0], z: [1, 0], h: [1, 0], s: [1, 0], sdg: [1, 0], t: [1, 0], tdg: [1, 0], id: [1, 0],
  rx: [1, 1], ry: [1, 1], rz: [1, 1], u1: [1, 1], u2: [1, 2], u3: [1, 3],
  cx: [2, 0], cz: [2, 0], swap: [2, 0], ccx: [3, 0],
  sx: [1, 0], sxdg: [1, 0], prx: [1, 2], gpi: [1, 1], gpi2: [1, 1],
  rzx: [2, 1], ecr: [2, 0], rxx: [2, 1], ryy: [2, 1], rzz: [2, 1], zz: [2, 1], ms: [2, 2, 1],
  cu1: [2, 1], iswap: [2, 0], xy: [2, 1], crz: [2, 1], cy: [2, 0], ch: [2, 0], cu3: [2, 3], csx: [2, 0],
};

const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const canonicalName = (name: string) => own(GATE_ALIASES, name.toLowerCase()) ?? name.toLowerCase();

/** True for names this module resolves itself, without a user definition. */
export function isBuiltinGate(name: string) {
  const canonical = canonicalName(name);
  return name === "U" || name === "CX" || CORE_GATES.has(canonical) || Object.hasOwn(DECOMPOSITIONS, canonical);
}

const costs = new Map<string, number>();

/** Number of core gates one application of `name` expands into (1 if it is not a dialect gate). */
export function dialectGateCost(name: string) {
  const canonical = canonicalName(name);
  if (!Object.hasOwn(DECOMPOSITIONS, canonical)) return 1;
  let cost = costs.get(canonical);
  if (cost === undefined) {
    cost = expandStatement(stmt(canonical, [0, 0, 0], ["a", "b", "c"])).length;
    costs.set(canonical, cost);
  }
  return cost;
}

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
}

/** The gates the built-in simulator runs itself, whatever the program says they are. */
const ENGINE_GATES = (createCircuit() as unknown as { basicGates: Record<string, unknown> }).basicGates;

const engineGate = (name: string) => own(ENGINE_GATES, name.toLowerCase()) as
  { numControlQubits?: number; numTargetQubits?: number; params?: string[] } | undefined;

/** A gate the program defines. `index` is its place among the definitions. */
interface OwnGate { name: string; index: number; params: string[]; qubits: string[]; body: string[] }

function formatParam(value: number) {
  const rounded = Math.round(value * 1e12) / 1e12;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function renderStatement(statement: Statement) {
  const params = statement.params.length ? `(${statement.params.map(formatParam).join(",")})` : "";
  return `${statement.name}${params} ${statement.args.join(",")};`;
}

function expandStatement(statement: Statement, depth = 0): Statement[] {
  if (depth > 8) throw new DialectError(`Gate "${statement.name}" expansion is too deep.`);
  if (CORE_GATES.has(statement.name)) return [statement];
  const decomposition = own(DECOMPOSITIONS, statement.name);
  if (!decomposition) throw new DialectError(`Gate "${statement.name}" is not supported by the universal transpiler.`);
  return decomposition(statement.params, statement.args).flatMap((inner) => expandStatement(inner, depth + 1));
}

interface GateCall { name: string; params: string | undefined; operands: string }

/**
 * Splits `name(params) operands`. The parentheses are matched by depth, so that
 * `rx(sqrt(4)) q[0]` is read as a gate call and not passed through unread.
 */
function parseGateCall(raw: string): GateCall | null {
  const head = /^([A-Za-z_][A-Za-z0-9_]*)(\s*)/.exec(raw);
  if (!head) return null;
  let rest = raw.slice(head[0].length);
  let params: string | undefined;
  if (rest.startsWith("(")) {
    let depth = 0;
    let end = -1;
    for (let index = 0; index < rest.length && end === -1; index += 1) {
      if (rest[index] === "(") depth += 1;
      else if (rest[index] === ")" && --depth === 0) end = index;
    }
    if (end === -1) return null;
    params = rest.slice(1, end);
    rest = rest.slice(end + 1).trim();
  } else if (!head[2]) return null;
  return rest ? { name: head[1], params, operands: rest } : null;
}

const GATE_HEADER = /^gate\s+([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_])(?:\s*\(([^)]*)\))?\s*([A-Za-z0-9_,][A-Za-z0-9_,\s]*)$/;
const list = (text: string) => text.split(",").map((piece) => piece.trim()).filter(Boolean);
const DEFINITION = /\bgate\s+([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_])(?:\s*\(([^)]*)\))?\s*((?:[A-Za-z0-9_,][A-Za-z0-9_,\s]*)?)\{([^{}]*)/g;

/** Splits a parameter list at the commas that are not inside parentheses. */
function splitParams(text: string): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") depth -= 1;
    else if (text[index] === "," && depth === 0) {
      pieces.push(text.slice(start, index));
      start = index + 1;
    }
  }
  pieces.push(text.slice(start));
  return pieces.map((piece) => piece.trim()).filter(Boolean);
}

function ownGates(text: string) {
  const gates = new Map<string, OwnGate>();
  let index = 0;
  // A string can hold anything, including text that looks like a definition.
  for (const [, name, params, qubits, body] of text.replace(/"[^"\n]*"/g, '""').matchAll(DEFINITION)) {
    gates.set(name, { name, index: index++, params: list(params ?? ""), qubits: list(qubits), body: body.split(";").map((line) => line.trim()).filter(Boolean) });
  }
  return gates;
}

/** How many private copies of gates one program may need, and how long they may be. */
const COPY_LIMIT = 1_000;
const COPIED_LINE_LIMIT = 10_000;
const COPY_DEPTH = 32;
/** No rewritten program may grow past this many characters, whatever it is made of. */
const TEXT_LIMIT = 4_000_000;
/** Statements read to compare one gate with the simulator's gate of the same name, and all of them together. */
const COMPARE_LIMIT = 128;
const COMPARE_TOTAL = 1_500;
/** Angles with no pattern to them, so a body that drops or swaps a parameter cannot pass by chance. */
const TRIAL_ANGLES = [[0.7137, 1.9341, 2.8719], [2.2913, 0.4729, 1.1887]];
/** Constants that neither the simulator nor the compiler can read as text. */
const UNREADABLE = /\b(?:tau|euler|e)\b|[\u03c0\u03c4\u2107\u212f]/;
/** Those, and the ways of writing a number that only the built-in simulator misreads. */
const HARD_TO_READ = new RegExp(`${UNREADABLE.source}|(?<![\\w.])\\.\\d|\\d\\.(?!\\d)|\\d[eE]\\d|\\bln\\b|\\b(?:Pi|PI|pI)\\b`);

/** A gate's name as the program wrote it, for a private copy made by `expandDialects`. */
export const writtenName = (name: string) => name.replace(/^qg\d*_\d+_/, "");

const tooLarge = () => new DialectError("Circuit is too large: gate definitions expand into too many operations.");

/** A gate's body as core gates on `wires`, to compare it with the simulator's own gate. */
function flatten(gate: OwnGate, values: number[], wires: string[], gates: Map<string, OwnGate>, budget: { left: number }): string[] {
  if (values.length !== gate.params.length || wires.length !== gate.qubits.length) throw tooLarge();
  const variables = new Map(gate.params.map((name, position) => [name, values[position]]));
  const qubits = new Map(gate.qubits.map((name, position) => [name, wires[position]]));
  return gate.body.flatMap((line) => {
    if (--budget.left < 0) throw tooLarge();
    if (/^barrier\b/.test(line)) return [];
    const call = parseGateCall(line);
    if (!call) {
      if (/^gphase\s*\(/.test(line)) return [];
      throw tooLarge();
    }
    const params = splitParams(call.params ?? "").map((text) => evaluateParam(text, variables));
    const args = list(call.operands).map((name) => {
      const wire = qubits.get(name);
      if (wire === undefined) throw tooLarge();
      return wire;
    });
    if (new Set(args).size !== args.length) throw tooLarge();
    const mine = gates.get(call.name);
    if (mine && mine.index < gate.index) return flatten(mine, params, args, gates, budget);
    const core = expandStatement(stmt(canonicalName(call.name), params, args));
    budget.left -= core.length - 1;
    if (budget.left < 0) throw tooLarge();
    return core.map(renderStatement);
  });
}

/**
 * The state the simulator reaches when each qubit a gate acts on starts out tied
 * to a spare one. Two gates give the same state only if they are the same gate.
 */
function fingerprint(statements: string[], qubits: number): Array<[number, number]> | null {
  const circuit = createCircuit() as unknown as {
    state: Record<number, number | { re: number; im: number } | undefined>;
    importQASM(source: string, report: (errors: unknown) => void, strict: boolean): void;
    run(): void;
  };
  const ties = Array.from({ length: qubits }, (_, index) => `h q[${qubits + index}];\ncx q[${qubits + index}],q[${index}];`);
  let failed = false;
  circuit.importQASM(`OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[${2 * qubits}];\n${[...ties, ...statements].join("\n")}\n`, (errors) => {
    failed = Array.isArray(errors) ? errors.length > 0 : Boolean(errors);
  }, false);
  if (failed) return null;
  circuit.run();
  return Array.from({ length: 4 ** qubits }, (_, index) => {
    const value = circuit.state[index] ?? 0;
    return typeof value === "number" ? [value, 0] : [value.re, value.im];
  });
}

/** True if two states differ by nothing but an overall phase, which cannot be measured. */
function samePhysics(left: Array<[number, number]>, right: Array<[number, number]>) {
  let re = 0;
  let im = 0;
  left.forEach(([a, b], index) => {
    const [c, d] = right[index];
    re += a * c + b * d;
    im += a * d - b * c;
  });
  return Math.hypot(re, im) > 1 - 1e-12;
}

/**
 * Whether a program's definition does what the built-in simulator's gate of the
 * same name does, as the definitions that OpenQASM exporters write out do.
 */
function restates(gate: OwnGate, gates: Map<string, OwnGate>, total: { left: number }) {
  // With a different number of qubits or parameters it cannot mean the same thing.
  const builtIn = engineGate(gate.name);
  if (!builtIn) return false;
  // Lowering a gate like this one needs the values of its parameters, which only a copy has.
  const needsValues = gate.params.length > 0 && gate.body.some((line) => {
    const call = parseGateCall(line);
    return Boolean(call?.params !== undefined && !gates.has(call.name) && !CORE_GATES.has(canonicalName(call.name)));
  });
  if (needsValues) return false;
  if (gate.qubits.length !== (builtIn.numControlQubits ?? 0) + (builtIn.numTargetQubits ?? 1)) return false;
  if (gate.params.length !== (builtIn.params?.length ?? 0)) return false;
  const wires = gate.qubits.map((_, index) => `q[${index}]`);
  try {
    return TRIAL_ANGLES.slice(0, gate.params.length ? 2 : 1).every((angles) => {
      const values = angles.slice(0, gate.params.length);
      const params = values.length ? `(${values.join(",")})` : "";
      const budget = { left: Math.min(COMPARE_LIMIT, total.left) };
      const allowed = budget.left;
      let body: string[];
      try {
        body = flatten(gate, values, wires, gates, budget);
      } finally {
        total.left -= allowed - Math.max(0, budget.left);
      }
      const meant = fingerprint(body, wires.length);
      const run = fingerprint([`${gate.name}${params} ${wires.join(",")};`], wires.length);
      return Boolean(meant && run && samePhysics(meant, run));
    });
  } catch {
    return false;
  }
}

function registerSizes(text: string, keyword: "qreg" | "creg") {
  const sizes = new Map<string, number>();
  for (const match of text.matchAll(new RegExp(`\\b${keyword}\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\[\\s*(\\d+)\\s*]`, "g"))) {
    sizes.set(match[1], Number(match[2]));
  }
  return sizes;
}

/** The parser invents a register for any name it has not seen, so check first. */
function assertDeclared(operands: string, registers: Map<string, number>, kind: string) {
  for (const operand of operands.split(",").map((piece) => piece.trim()).filter(Boolean)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[\s*(\d+)\s*])?$/.exec(operand);
    if (!match) {
      // Two statements run together read as one operand.
      if (/\n|\]\s*[A-Za-z_]/.test(operand)) {
        const before = operand.split(/\n|(?<=\])\s*(?=[A-Za-z_])/)[0].trim();
        throw new DialectError(`Missing ";" after "${before.slice(0, 60)}".`);
      }
      throw new DialectError(`Could not read the ${kind} "${operand.slice(0, 60)}".`);
    }
    const size = registers.get(match[1]);
    if (size === undefined) throw new DialectError(`"${match[1]}" is not a declared ${kind} register.`);
    if (match[2] !== undefined && Number(match[2]) >= size) throw new DialectError(`Index out of range: ${operand}.`);
  }
}

/** `(params)`, with the values worked out if `pattern` finds something that cannot be left as text. */
function respell(params: string, pattern: RegExp) {
  const asWritten = `(${params.trim()})`;
  if (!pattern.test(asWritten)) return asWritten;
  try {
    return `(${splitParams(params).map((text) => formatParam(evaluateParam(text))).join(",")})`;
  } catch {
    return asWritten;
  }
}

/**
 * The same program, written the way the built-in simulator reads it correctly.
 * It drops a call that mixes one qubit with a whole register and misreads some
 * numbers. Everything else takes the program as it is, so it stays short.
 */
export function forEngine(qasm: string): string {
  const source = stripComments(qasm);
  const registers = registerSizes(source, "qreg");
  const pieces: string[] = [];
  let length = 0;
  let changed = false;
  let formals = false;
  const keep = (piece: string) => {
    length += piece.length;
    if (length > TEXT_LIMIT) throw tooLarge();
    pieces.push(piece);
  };
  for (const [piece] of source.matchAll(/[^;{}]*(?:[;{}]|$)/g)) {
    const end = piece.slice(-1);
    // Inside a gate that takes parameters their names have no values yet.
    if (end === "{") formals = /\([^)]*[^)\s]/.test(piece);
    if (end === "}") formals = false;
    const text = end === ";" && !formals ? piece.slice(0, -1).trim() : "";
    const condition = /^if\s*\([^)]*\)\s*/.exec(text)?.[0] ?? "";
    const rest = text.slice(condition.length);
    const call = /^(OPENQASM|include|qreg|creg|measure|barrier|reset|delay|opaque)\b/i.test(rest) ? null : parseGateCall(rest);
    const args = call ? list(call.operands) : [];
    const wide = args.filter((arg) => registers.has(arg));
    const mixed = wide.length > 0 && args.some((arg) => arg.includes("["));
    const params = call?.params === undefined ? "" : respell(call.params, HARD_TO_READ);
    if (!call || (!mixed && (call.params === undefined || params === `(${call.params.trim()})`))) {
      keep(piece);
      continue;
    }
    changed = true;
    keep(/^\s*/.exec(piece)![0]);
    const rows = mixed ? registers.get(wide[0])! : 1;
    for (let row = 0; row < rows; row += 1) {
      const operands = args.map((arg) => (mixed && registers.has(arg) ? `${arg}[${row}]` : arg));
      keep(`${row ? "\n" : ""}${condition}${call.name}${params} ${operands.join(",")};`);
    }
  }
  return changed ? pieces.join("") : qasm;
}

/** What surrounds the statements being read: nothing at the top level of a program. */
interface Inside {
  formals: Set<string>;
  /** Only gates defined before this one are visible. */
  index: number;
  /** How many parameters the gate being read takes. */
  params: number;
  /** Values of those parameters and short qubit names, while a private copy is made. */
  variables?: Map<string, number>;
  rename?: Map<string, string>;
  /** A definition that is replaced by copies is only checked, never sent on. */
  checkOnly?: boolean;
  depth: number;
}

/**
 * The built-in simulator runs its own gate instead of a program's gate of the
 * same name, and mixes up gate parameters. Calls to such gates go to a private
 * copy of the definition, one for each set of parameter values, with the values
 * filled in. A gate stays one definition however often it is called.
 *
 * `native` names the gates whose definition matches the simulator's own.
 */
function rewriteProgram(text: string, gates: Map<string, OwnGate>, native: Set<string>, copyParameterized: boolean) {
  const copied = new Set<string>();
  for (const gate of gates.values()) {
    // `Measure` and its like read as the statement itself, so they cannot be renamed.
    if (/^(measure|barrier|reset|delay|opaque)$/i.test(gate.name)) continue;
    const callsCopy = () => gate.body.some((line) => copied.has(parseGateCall(line)?.name ?? ""));
    // Left alone, unless a copy it calls needs the value of one of its parameters.
    if (native.has(gate.name) && !(gate.params.length && callsCopy())) continue;
    if (engineGate(gate.name) || (gate.params.length > 0 && (copyParameterized || callsCopy()))) copied.add(gate.name);
  }
  // A prefix the program does not use anywhere, so no name of its own can clash.
  const taken = new Set(Array.from(text.matchAll(/qg(\d*)_/gi), (match) => match[1]));
  let tag = "";
  for (let next = 0; taken.has(tag); next += 1) tag = String(next);
  const prefix = `qg${tag}_`;
  const copies = new Map<string, string>();
  let copiedLines = 0;
  let characters = 0;
  const output: string[] = [];
  const classical = registerSizes(text, "creg");

  const emit = (lines: string[], line: string) => {
    characters += line.length + 1;
    if (characters > TEXT_LIMIT) throw tooLarge();
    lines.push(line);
  };

  /** The private name for `gate` with these values, defining it first if it is new. */
  const copy = (gate: OwnGate, values: number[], depth: number): string => {
    const key = `${gate.name}(${values.map(formatParam).join(",")})`;
    const known = copies.get(key);
    if (known) return known;
    if (copies.size >= COPY_LIMIT || depth > COPY_DEPTH || copiedLines + gate.body.length > COPIED_LINE_LIMIT) throw tooLarge();
    const variables = new Map(gate.params.map((name, position) => [name, values[position]]));
    const rename = new Map(gate.qubits.map((name, position) => [name, `${prefix}a${position}`]));
    const body: string[] = [];
    read(gate.body.map((line) => `${line};`).join("\n"), body, {
      formals: new Set(gate.qubits), index: gate.index, params: gate.params.length, variables, rename, depth,
    });
    copiedLines += body.length;
    if (copiedLines > COPIED_LINE_LIMIT) throw tooLarge();
    const name = `${prefix}${copies.size}_${gate.name.slice(0, 40)}`;
    copies.set(key, name);
    emit(output, `gate ${name} ${[...rename.values()].join(",")} {\n${body.join("\n")}\n}`);
    return name;
  };

  const read = (source: string, lines: string[], inside?: Inside) => {
    const registers = inside ? new Map<string, number>() : registerSizes(source, "qreg");
    const shown = (args: string[]) => (inside?.rename ? args.map((arg) => inside.rename!.get(arg) ?? arg) : args);
    let cursor = 0;
    let brace = source.indexOf("{");
    while (cursor < source.length) {
      const semicolon = source.indexOf(";", cursor);
      if (brace !== -1 && brace < cursor) brace = source.indexOf("{", cursor);
      if (brace !== -1 && (semicolon === -1 || brace < semicolon)) {
        // Expand provider-native gates inside user-defined `gate` bodies (D14).
        let depth = 0;
        let end = brace;
        for (; end < source.length; end += 1) {
          if (source[end] === "{") depth += 1;
          if (source[end] === "}") { depth -= 1; if (depth === 0) break; }
        }
        if (depth !== 0) throw new DialectError("Unbalanced braces in gate definition.");
        const header = source.slice(cursor, brace).trim();
        const definition = GATE_HEADER.exec(header);
        // The parser skips any other block, along with everything inside it.
        if (!definition) throw new DialectError("Only gate definitions can use braces. Write each instruction as its own statement.");
        const checkOnly = copied.has(definition[1]);
        const body: string[] = [];
        read(source.slice(brace + 1, end), body, {
          formals: new Set(list(definition[3])), index: gates.get(definition[1])?.index ?? 0,
          params: list(definition[2] ?? "").length, checkOnly, depth: 0,
        });
        if (!checkOnly) emit(lines, `${header} {\n${body.join("\n")}\n}`);
        cursor = end + 1;
        continue;
      }
      if (semicolon === -1) {
        if (source.slice(cursor).trim()) emit(lines, source.slice(cursor));
        break;
      }
      const raw = source.slice(cursor, semicolon).trim();
      cursor = semicolon + 1;
      if (!raw) continue;

      if (/^(OPENQASM|include|qreg|creg|measure|barrier|reset|delay|opaque)\b/i.test(raw)) {
        const action = /^(measure|barrier|reset)\b\s*(.*)$/s.exec(raw);
        if (action && !inside) {
          const [qubits, bits] = action[2].split("->");
          assertDeclared(qubits, registers, "qubit");
          if (bits !== undefined) assertDeclared(bits, classical, "classical");
        }
        emit(lines, inside?.rename && action?.[1] === "barrier" ? `barrier ${shown(list(action[2])).join(",")};` : `${raw};`);
        continue;
      }

      const condition = /^if\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)[^)]*\)\s*/.exec(raw);
      if (condition && !inside && !classical.has(condition[1])) {
        throw new DialectError(`"${condition[1]}" is not a declared classical register.`);
      }
      const call = parseGateCall(condition ? raw.slice(condition[0].length) : raw);
      if (!call) {
        // A global phase cannot be measured, so it is safe to leave out.
        if (!condition && /^gphase\s*\(.*\)$/s.test(raw)) continue;
        // Never pass an unread statement on: the parser ignores what it does not
        // know, which would run a different circuit from the one submitted.
        throw new DialectError(`Could not read the statement "${raw.slice(0, 60)}".`);
      }
      // A body sees only the gates defined before it.
      const defined = gates.get(call.name);
      const mine = defined && defined.index < (inside?.index ?? Infinity) ? defined : undefined;
      const custom: Signature | undefined = mine && [mine.qubits.length, mine.params.length];
      const name = canonicalName(call.name);
      const signature = custom ?? own(SIGNATURES, name);
      if (!signature) throw new DialectError(`Gate "${call.name}" is not supported by the universal transpiler.`);
      if (condition && !custom && !CORE_GATES.has(name)) {
        throw new DialectError(`Conditional "${call.name}" gates are not supported; use core gates inside if().`);
      }

      const [arity, fewest, optional = 0] = signature;
      const written = splitParams(call.params ?? "");
      if (written.length < fewest || written.length > fewest + optional) {
        throw new DialectError(`Gate "${call.name}" expects ${fewest} parameter(s), received ${written.length}.`);
      }
      const argList = list(call.operands);

      // Broadcast whole-register arguments (e.g. `sx q;`). QASM broadcasts
      // element-wise, so every register argument advances together.
      const expandArgs = (args: string[]): string[][] => {
        const broadcastRegisters = args.filter((arg) => !arg.includes("[") && registers.has(arg));
        if (!broadcastRegisters.length) return [args];
        const sizes = new Set(broadcastRegisters.map((register) => registers.get(register)!));
        if (sizes.size > 1) throw new DialectError(`Gate "${call.name}" broadcasts registers of different sizes.`);
        const size = [...sizes][0];
        const rows: string[][] = [];
        for (let qubit = 0; qubit < size; qubit += 1) {
          rows.push(args.map((arg) => (!arg.includes("[") && registers.has(arg) ? `${arg}[${qubit}]` : arg)));
        }
        return rows;
      };

      if (inside) {
        const unknown = argList.find((arg) => !inside.formals.has(arg));
        if (unknown) throw new DialectError(`"${unknown}" is not a qubit of this gate definition.`);
      } else assertDeclared(call.operands, registers, "qubit");
      const rows = expandArgs(argList);
      for (const args of rows) {
        if (args.length !== arity) {
          throw new DialectError(`Gate "${call.name}" expects ${arity} qubit argument(s), received ${args.length}.`);
        }
        if (new Set(args.map((arg) => arg.replace(/\s+/g, ""))).size !== args.length) {
          throw new DialectError(`Gate "${call.name}" needs different qubits, but one is repeated.`);
        }
      }

      if (inside?.checkOnly) continue;
      const values = () => written.map((param) => evaluateParam(param, inside?.variables));
      // Inside a copy the parameters have values. Elsewhere the text is kept, unless
      // it names a constant that cannot be read.
      const params = () => {
        if (call.params === undefined) return "";
        if (inside?.variables) return `(${values().map(formatParam).join(",")})`;
        return inside?.params ? `(${call.params.trim()})` : respell(call.params, UNREADABLE);
      };
      if (mine || CORE_GATES.has(name)) {
        const copyName = mine && copied.has(call.name) ? copy(mine, values(), (inside?.depth ?? 0) + 1) : undefined;
        const gate = `${condition?.[0] ?? ""}${copyName ?? `${mine ? call.name : name}${params()}`}`;
        emit(lines, `${gate} ${shown(argList).join(",")};`);
        continue;
      }

      const numbers = values();
      for (const args of rows) {
        for (const expanded of expandStatement(stmt(name, numbers, shown(args)))) {
          emit(lines, renderStatement(expanded));
        }
      }
    }
  };

  read(text, output);
  return { output: output.join("\n"), copies: copies.size };
}

/**
 * Rewrites provider-native and extended gates in an OpenQASM 2 program into the
 * core qelib1 set. Register declarations, includes, measure, barrier, and reset
 * pass through. User-defined `gate` bodies are expanded (D14); calls to those
 * gates stay calls. Unknown gates raise DialectError.
 *
 * `check` throws if a rewritten program is over a limit.
 */
export function expandDialects(source: string, check?: (output: string) => unknown): string {
  const text = stripComments(source);
  const gates = ownGates(text);
  const native = new Set<string>();
  const comparing = { left: COMPARE_TOTAL };
  for (const gate of gates.values()) {
    if (engineGate(gate.name) && restates(gate, gates, comparing)) native.add(gate.name);
  }
  if ([...gates.values()].some((gate) => gate.params.length > 0 && !engineGate(gate.name))) {
    try {
      const { output } = rewriteProgram(text, gates, native, true);
      check?.(output);
      return output;
    } catch {
      // Copying parameterized gates avoids a simulator fault. It is never a reason to refuse a program.
    }
  }
  const { output, copies } = rewriteProgram(text, gates, native, false);
  if (copies) {
    try {
      check?.(output);
    } catch (error) {
      throw new DialectError(error instanceof Error ? error.message : "Circuit is too large.");
    }
  }
  return output;
}
