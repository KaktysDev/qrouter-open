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

/** Evaluates a QASM parameter expression (numbers, pi, + - * / and parentheses). */
export function evaluateParam(expression: string): number {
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
    if (peek() === "-") { index += 1; return -parsePrimary(); }
    if (peek() === "+") { index += 1; return parsePrimary(); }
    const rest = input.slice(index);
    const pi = /^(pi|π)/i.exec(rest);
    if (pi) { index += pi[0].length; return PI; }
    const num = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) { index += num[0].length; return Number(num[0]); }
    throw new DialectError(`Could not evaluate parameter "${expression}".`);
  }
  function parseMulDiv(): number {
    let value = parsePrimary();
    for (;;) {
      skip();
      if (peek() === "*") { index += 1; value *= parsePrimary(); }
      else if (peek() === "/") { index += 1; value /= parsePrimary(); }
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

const GATE_HEADER = /^gate\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?\s*([A-Za-z0-9_,\s]+)$/;
const list = (text: string) => text.split(",").map((piece) => piece.trim()).filter(Boolean);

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

/**
 * Rewrites provider-native and extended gates in an OpenQASM 2 program into the
 * core qelib1 set. Register declarations, includes, measure, barrier, and reset
 * pass through. User-defined `gate` bodies are expanded (D14); calls to those
 * gates stay as-is. Unknown gates raise DialectError.
 */
export function expandDialects(source: string, scope?: { gates: Map<string, Signature>; formals: Set<string> }): string {
  const text = stripComments(source);
  const registers = registerSizes(text, "qreg");
  const classical = registerSizes(text, "creg");
  const userGates = new Map(scope?.gates);
  for (const match of text.matchAll(/\bgate\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?\s*([A-Za-z0-9_,\s]*)\{/g)) {
    userGates.set(match[1], [list(match[3]).length, list(match[2] ?? "").length]);
  }

  const output: string[] = [];
  let cursor = 0;
  let brace = text.indexOf("{");
  while (cursor < text.length) {
    const semicolon = text.indexOf(";", cursor);
    if (brace !== -1 && brace < cursor) brace = text.indexOf("{", cursor);
    if (brace !== -1 && (semicolon === -1 || brace < semicolon)) {
      // Expand provider-native gates inside user-defined `gate` bodies (D14).
      let depth = 0;
      let end = brace;
      for (; end < text.length; end += 1) {
        if (text[end] === "{") depth += 1;
        if (text[end] === "}") { depth -= 1; if (depth === 0) break; }
      }
      if (depth !== 0) throw new DialectError("Unbalanced braces in gate definition.");
      const header = text.slice(cursor, brace).trim();
      const definition = GATE_HEADER.exec(header);
      // The parser skips any other block, along with everything inside it.
      if (!definition) throw new DialectError("Only gate definitions can use braces. Write each instruction as its own statement.");
      const inner = text.slice(brace + 1, end);
      const expandedBody = expandDialects(inner, { gates: userGates, formals: new Set(list(definition[3])) });
      output.push(`${header} {\n${expandedBody}\n}`);
      cursor = end + 1;
      continue;
    }
    if (semicolon === -1) {
      if (text.slice(cursor).trim()) output.push(text.slice(cursor));
      break;
    }
    const raw = text.slice(cursor, semicolon).trim();
    cursor = semicolon + 1;
    if (!raw) continue;

    if (/^(OPENQASM|include|qreg|creg|measure|barrier|reset|delay|opaque)\b/i.test(raw)) {
      const action = /^(measure|barrier|reset)\b\s*(.*)$/s.exec(raw);
      if (action && !scope) {
        const [qubits, bits] = action[2].split("->");
        assertDeclared(qubits, registers, "qubit");
        if (bits !== undefined) assertDeclared(bits, classical, "classical");
      }
      output.push(`${raw};`);
      continue;
    }

    const condition = /^if\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)[^)]*\)\s*/.exec(raw);
    if (condition && !scope && !classical.has(condition[1])) {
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
    const originalName = call.name;
    const custom = userGates.get(originalName);
    const name = canonicalName(originalName);
    const signature = custom ?? own(SIGNATURES, name);
    if (!signature) throw new DialectError(`Gate "${originalName}" is not supported by the universal transpiler.`);
    if (condition && !custom && !CORE_GATES.has(name)) {
      throw new DialectError(`Conditional "${originalName}" gates are not supported; use core gates inside if().`);
    }

    const [arity, fewest, optional = 0] = signature;
    const given = splitParams(call.params ?? "").length;
    if (given < fewest || given > fewest + optional) {
      throw new DialectError(`Gate "${originalName}" expects ${fewest} parameter(s), received ${given}.`);
    }
    const argList = list(call.operands);

    // Broadcast whole-register arguments (e.g. `sx q;`). QASM broadcasts
    // element-wise, so every register argument advances together.
    const expandArgs = (args: string[]): string[][] => {
      const broadcastRegisters = args.filter((arg) => !arg.includes("[") && registers.has(arg));
      if (!broadcastRegisters.length) return [args];
      const sizes = new Set(broadcastRegisters.map((register) => registers.get(register)!));
      if (sizes.size > 1) throw new DialectError(`Gate "${originalName}" broadcasts registers of different sizes.`);
      const size = [...sizes][0];
      const rows: string[][] = [];
      for (let qubit = 0; qubit < size; qubit += 1) {
        rows.push(args.map((arg) => (!arg.includes("[") && registers.has(arg) ? `${arg}[${qubit}]` : arg)));
      }
      return rows;
    };

    if (scope) {
      const unknown = argList.find((arg) => !scope.formals.has(arg));
      if (unknown) throw new DialectError(`"${unknown}" is not a qubit of this gate definition.`);
    } else assertDeclared(call.operands, registers, "qubit");
    const rows = expandArgs(argList);
    for (const args of rows) {
      if (args.length !== arity) {
        throw new DialectError(`Gate "${originalName}" expects ${arity} qubit argument(s), received ${args.length}.`);
      }
      if (new Set(args.map((arg) => arg.replace(/\s+/g, ""))).size !== args.length) {
        throw new DialectError(`Gate "${originalName}" needs different qubits, but one is repeated.`);
      }
    }

    if (custom) { output.push(`${raw};`); continue; }
    if (CORE_GATES.has(name)) {
      const params = call.params === undefined ? "" : `(${call.params.trim()})`;
      output.push(`${condition?.[0] ?? ""}${name}${params} ${argList.join(",")};`);
      continue;
    }

    const params = splitParams(call.params ?? "").map(evaluateParam);
    for (const args of rows) {
      for (const expanded of expandStatement(stmt(name, params, args))) {
        output.push(renderStatement(expanded));
      }
    }
  }

  return output.join("\n");
}
