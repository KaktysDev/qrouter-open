/**
 * Size and shape limits for circuit source, applied before anything parses or
 * expands it. Downstream parsers only ever see the normalized text returned
 * here, so comments and whitespace are interpreted in exactly one place.
 *
 * The worker has its own checks in services/simulator/source_guard.py.
 */

import { dialectGateCost, isBuiltinGate } from "./dialects";
import { EncodingError } from "./encoding/types";

export const SOURCE_LIMITS = {
  qubits: 1_024,
  clbits: 4_096,
  /** Operations after register broadcast and gate-definition expansion. */
  operations: 50_000,
  /** Qubits × operations: the parser allocates one cell per pair. */
  cells: 8_000_000,
  /** User-gate calls × qubits × operations: each call rewrites the grid. */
  callWork: 50_000_000_000,
  definitionStatements: 1_024,
  gateDepth: 32,
  blockDepth: 32,
  parenDepth: 64,
  groupLength: 2_048,
  tokenLength: 256,
  statementLength: 32_768,
  parameterGrowth: 64,
  parameterCharacters: 4_000_000,
} as const;

const STANDARD_INCLUDES = ["qelib1.inc", "stdgates.inc"];

const NUMBER = /\p{N}+(?:\.\p{N}*)?(?:[eE][+-]?\p{N}+)?/uy;
const WORD = /[\p{L}_][\p{L}\p{N}_]*/uy;
const IDENTIFIERS = /(?<![\p{L}\p{N}_.])[\p{L}_][\p{L}\p{N}_]*/gu;
/** Type keywords whose bracketed number is not a register index. */
const TYPE_WIDTHS = new Set(["delay", "int", "uint", "float", "angle", "complex", "duration", "array"]);

function fail(message: string): never {
  throw new EncodingError(message);
}

function tooLarge(what: string, limit: number): never {
  fail(`Circuit is too large: more than ${limit.toLocaleString("en-US")} ${what}.`);
}

/** Index of the first character after any whitespace and comments at `from`. */
function skipTrivia(source: string, from: number): number {
  let index = from;
  while (index < source.length) {
    if (/\s/.test(source[index])) index += 1;
    else if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index += 1;
    } else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) fail("Unterminated block comment.");
      index = end + 2;
    } else break;
  }
  return index;
}

function matchAt(pattern: RegExp, source: string, index: number) {
  pattern.lastIndex = index;
  return pattern.exec(source)?.[0] ?? null;
}

function readString(source: string, index: number) {
  const quote = source[index];
  let end = index + 1;
  while (end < source.length && source[end] !== quote && source[end] !== "\n" && source[end] !== "\r") end += 1;
  if (source[end] !== quote) fail("Unterminated string literal.");
  return { value: source.slice(index + 1, end), end: end + 1 };
}

function includeError(name: string): never {
  fail(`Filesystem and non-standard includes are not allowed. "${name.slice(0, 80)}" is not in the standard include allow-list (${STANDARD_INCLUDES.join(", ")}).`);
}

/**
 * Removes comments, collapses whitespace and rewrites the two permitted include
 * statements to one canonical spelling. Every other use of `include` is rejected.
 */
export function normalizeSource(source: string): string {
  const output: string[] = [];
  let gap = "";
  const emit = (text: string) => {
    output.push(gap, text);
    gap = "";
  };
  let index = 0;
  while (index < source.length) {
    const afterTrivia = skipTrivia(source, index);
    if (afterTrivia > index) {
      if (source.slice(index, afterTrivia).includes("\n")) gap = "\n";
      else gap ||= " ";
      index = afterTrivia;
      continue;
    }
    const character = source[index];
    if (character === '"' || character === "'") {
      const literal = readString(source, index);
      if (/[;{}[\]/\\]/.test(literal.value)) fail("String literals may not contain punctuation or paths.");
      emit(source.slice(index, literal.end));
      index = literal.end;
      continue;
    }
    const token = matchAt(NUMBER, source, index) ?? matchAt(WORD, source, index);
    if (!token) {
      emit(character);
      index += 1;
      continue;
    }
    if (token.length > SOURCE_LIMITS.tokenLength) fail("Circuit contains an identifier or number that is too long.");
    index += token.length;
    if (token.toLowerCase() !== "include") {
      emit(token);
      continue;
    }
    index = skipTrivia(source, index);
    if (source[index] !== '"' && source[index] !== "'") includeError(source.slice(index, index + 40));
    const literal = readString(source, index);
    if (!STANDARD_INCLUDES.includes(literal.value)) includeError(literal.value);
    index = skipTrivia(source, literal.end);
    if (source[index] !== ";") includeError(literal.value);
    emit(`include "${literal.value}";`);
    index += 1;
  }
  return output.join("");
}

type Block = { header: string; body: Array<string | Block> };

function parseBlocks(source: string): Array<string | Block> {
  const root: Block = { header: "", body: [] };
  const stack = [root];
  let start = 0;
  const take = (end: number) => {
    const text = source.slice(start, end).trim();
    start = end + 1;
    if (text.length > SOURCE_LIMITS.statementLength) fail("Circuit contains a statement that is too long.");
    return text;
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character !== ";" && character !== "{" && character !== "}") continue;
    const text = take(index);
    const parent = stack[stack.length - 1];
    if (character === "{") {
      if (stack.length > SOURCE_LIMITS.blockDepth) fail("Circuit blocks are nested too deeply.");
      const block: Block = { header: text, body: [] };
      parent.body.push(block);
      stack.push(block);
      continue;
    }
    if (text) parent.body.push(text);
    if (character === "}") {
      if (stack.length === 1) fail("Unbalanced braces in program.");
      stack.pop();
    }
  }
  if (stack.length > 1) fail("Unbalanced braces in program.");
  const tail = take(source.length);
  if (tail) root.body.push(tail);
  return root.body;
}

/** Checks expression nesting and returns the text inside top-level parentheses. */
function parameterText(statement: string): string {
  if (/(?:[-+]\s?){65,}/.test(statement)) fail("Circuit contains an expression that is nested too deeply.");
  let depth = 0;
  let opened = 0;
  let inside = "";
  for (let index = 0; index < statement.length; index += 1) {
    const character = statement[index];
    if (character === "(") {
      if (depth === 0) opened = index + 1;
      depth += 1;
      if (depth > SOURCE_LIMITS.parenDepth) fail("Circuit contains an expression that is nested too deeply.");
    } else if (character === ")" && depth > 0) {
      depth -= 1;
      if (depth > 0) continue;
      if (index - opened > SOURCE_LIMITS.groupLength) fail("Circuit contains a parameter list that is too long.");
      inside += statement.slice(opened, index);
    }
  }
  return inside;
}

/**
 * The statement without its leading `if`, `while` or `switch` conditions. A
 * condition reads its register once; it does not broadcast over it.
 */
function withoutConditions(statement: string): string {
  let rest = statement;
  for (;;) {
    const opening = /^\s*(?:else\s+)?(?:if|while|switch)\s*\(/.exec(rest);
    if (!opening) return rest;
    let index = opening[0].length;
    for (let depth = 1; depth > 0; index += 1) {
      // An unbalanced condition is left in place and counted as written.
      if (index >= rest.length) return rest;
      if (rest[index] === "(") depth += 1;
      else if (rest[index] === ")") depth -= 1;
    }
    rest = rest.slice(index).trimStart();
  }
}

/** size: expanded operations; a, b: expanded parameter characters ≤ a × argument + b. */
type Definition = { size: number; depth: number; a: number; b: number };

export function guardSource(source: string): string {
  const normalized = normalizeSource(source);
  const tree = parseBlocks(normalized);

  const qubitRegisters = new Map<string, number>();
  const clbitRegisters = new Map<string, number>();
  const definitions: Block[] = [];
  const statements: string[] = [];
  let totalQubits = 0;
  let totalClbits = 0;
  let undeclaredWidth = 0;

  const declaration = (text: string) => /^(qreg|qubit|creg|bit)\b\s*(?:\[\s*(\d+)\s*\])?\s*([\p{L}_][\p{L}\p{N}_]*)\s*(?:\[\s*(\d+)\s*\])?/u.exec(text);

  const collect = (nodes: Array<string | Block>, inDefinition: boolean) => {
    for (const node of nodes) {
      const text = typeof node === "string" ? node : node.header;
      const isDefinition = typeof node !== "string" && /^gate\b/i.test(text);
      if (/(?<![\p{L}\p{N}_])gate(?![\p{L}\p{N}_])/u.test(isDefinition ? text.slice(4) : text)) fail("Malformed gate definition.");
      if (isDefinition) {
        if (inDefinition) fail("Gate definitions cannot be nested.");
        definitions.push(node);
        continue;
      }
      const register = declaration(text);
      if (/^[qc]reg\b/.test(text) && register?.[0] !== text) fail("Malformed register declaration.");
      if (register) {
        const quantum = register[1] === "qreg" || register[1] === "qubit";
        const size = Number(register[2] ?? register[4] ?? 1);
        if (quantum) {
          totalQubits += size;
          if (totalQubits > SOURCE_LIMITS.qubits) tooLarge("qubits", SOURCE_LIMITS.qubits);
          qubitRegisters.set(register[3], size);
        } else {
          totalClbits += size;
          if (totalClbits > SOURCE_LIMITS.clbits) tooLarge("classical bits", SOURCE_LIMITS.clbits);
          clbitRegisters.set(register[3], size);
        }
      }
      if (!inDefinition && text && (!register || text.includes("measure"))) statements.push(text);
      if (typeof node !== "string") collect(node.body, inDefinition);
    }
  };
  collect(tree, false);

  const checkIndexes = (text: string) => {
    if (declaration(text) && !text.includes("measure")) return;
    for (const match of text.matchAll(/([\p{L}_][\p{L}\p{N}_]*)\s*\[\s*(\d+)\s*\]/gu)) {
      const [, name, digits] = match;
      const index = Number(digits);
      if (TYPE_WIDTHS.has(name)) continue;
      if (name === "qubit" || name === "bit") {
        const limit = name === "qubit" ? SOURCE_LIMITS.qubits : SOURCE_LIMITS.clbits;
        if (index > limit) tooLarge(name === "qubit" ? "qubits" : "classical bits", limit);
        continue;
      }
      const size = Math.max(qubitRegisters.get(name) ?? -1, clbitRegisters.get(name) ?? -1);
      if (size >= 0) {
        if (index >= size) fail(`Index out of range: ${name}[${digits}].`);
      } else {
        if (index >= SOURCE_LIMITS.qubits) fail(`Index out of range: ${name}[${digits}].`);
        undeclaredWidth = Math.max(undeclaredWidth, index + 1);
      }
    }
  };

  const header = (block: Block) => {
    const names = block.header.slice(4).match(IDENTIFIERS) ?? [];
    const parameters = new Set(parameterText(block.header).match(IDENTIFIERS) ?? []);
    return { name: names[0] ?? "", parameters, operands: Math.max(1, names.length - 1 - parameters.size) };
  };
  const definedNames = new Set(definitions.map((block) => header(block).name.toLowerCase()));
  if (definedNames.size !== definitions.length) fail("A gate is defined more than once.");
  const defined = new Set(definitions.map((block) => header(block).name));

  const known = new Map<string, Definition>();
  let operations = 0;
  const add = (count: number) => {
    operations += count;
    if (operations > SOURCE_LIMITS.operations) tooLarge("operations after expansion", SOURCE_LIMITS.operations);
  };

  for (const block of definitions) {
    const { name, parameters, operands } = header(block);
    const body: string[] = [];
    const flatten = (nodes: Array<string | Block>) => {
      for (const node of nodes) {
        if (typeof node === "string") body.push(node);
        else {
          if (/(?<![\p{L}\p{N}_])gate(?![\p{L}\p{N}_])/u.test(node.header)) fail("Gate definitions cannot be nested.");
          body.push(node.header);
          flatten(node.body);
        }
      }
    };
    flatten(block.body);
    if (body.length > SOURCE_LIMITS.definitionStatements) tooLarge("statements in one gate definition", SOURCE_LIMITS.definitionStatements);

    const definition: Definition = { size: 0, depth: 1, a: 0, b: 0 };
    for (const statement of body) {
      const params = parameterText(statement);
      const references = (params.match(IDENTIFIERS) ?? []).filter((identifier) => parameters.has(identifier)).length;
      let weight = 1;
      let callee: Definition | undefined;
      const callName = /^(?:if\s*\([^)]*\)\s*)*([\p{L}_][\p{L}\p{N}_]*)/u.exec(statement)?.[1];
      for (const identifier of statement.match(IDENTIFIERS) ?? []) {
        const earlier = known.get(identifier.toLowerCase());
        // U and CX are built in, unless the program has a gate of exactly that name.
        if (earlier && ((identifier !== "U" && identifier !== "CX") || defined.has(identifier))) {
          if (!callee || earlier.size > callee.size) callee = earlier;
          weight = Math.max(weight, earlier.size);
          continue;
        }
        if (identifier === callName && definedNames.has(identifier.toLowerCase()) && !isBuiltinGate(identifier)) {
          fail(`Gate "${identifier.slice(0, 80)}" is used before it is defined.`);
        }
        weight = Math.max(weight, dialectGateCost(identifier));
      }
      definition.size += /^barrier\b/.test(statement) ? operands : weight;
      if (definition.size > SOURCE_LIMITS.operations) tooLarge("operations after expansion", SOURCE_LIMITS.operations);
      const length = params.length + 2 * references;
      definition.depth = Math.max(definition.depth, (callee?.depth ?? 0) + 1);
      definition.a = Math.max(definition.a, callee ? callee.a * references : references);
      definition.b = Math.max(definition.b, callee ? callee.a * length + callee.b : length);
    }
    if (definition.depth > SOURCE_LIMITS.gateDepth) fail("Gate definitions are nested too deeply.");
    if (definition.a > SOURCE_LIMITS.parameterGrowth || definition.b > SOURCE_LIMITS.parameterCharacters) {
      fail("Gate parameters expand too much.");
    }
    definition.size = Math.max(1, definition.size);
    add(definition.size);
    known.set(name.toLowerCase(), definition);
  }

  let calls = 0;
  let parameterCharacters = 0;
  for (const statement of statements) {
    if (/^(?:OPENQASM|include|opaque|pragma|input|output)\b/i.test(statement)) continue;
    if ((statement.match(/\b(?:if|for|while|switch)\b/g)?.length ?? 0) > SOURCE_LIMITS.blockDepth) {
      fail("Circuit blocks are nested too deeply.");
    }
    checkIndexes(statement);
    parameterText(statement); // nesting limits cover conditions too
    const operation = withoutConditions(statement);
    const params = parameterText(operation);
    let weight = 1;
    let callee: Definition | undefined;
    let widest = 1;
    let combined = 0;
    for (const match of operation.matchAll(IDENTIFIERS)) {
      const identifier = match[0];
      const definition = known.get(identifier.toLowerCase());
      if (definition) {
        if (!callee || definition.size > callee.size) callee = definition;
        weight = Math.max(weight, definition.size);
      } else weight = Math.max(weight, dialectGateCost(identifier));
      const size = Math.max(qubitRegisters.get(identifier) ?? 0, clbitRegisters.get(identifier) ?? 0);
      if (size && !/^\s*\[/.test(operation.slice(match.index + identifier.length, match.index + identifier.length + 8))) {
        widest = Math.max(widest, size);
        combined += size;
      }
    }
    const width = /^barrier\b/.test(operation) ? Math.max(1, combined) : widest;
    add(weight * width);
    if (callee) calls += width;
    parameterCharacters += callee
      ? width * callee.size * (callee.a * params.length + callee.b)
      : width * weight * params.length;
    if (parameterCharacters > SOURCE_LIMITS.parameterCharacters) fail("Gate parameters expand too much.");
  }

  const wires = Math.max(1, totalQubits + undeclaredWidth);
  if (wires * operations > SOURCE_LIMITS.cells) {
    fail(`Circuit is too large: ${wires} qubits × ${operations.toLocaleString("en-US")} operations exceeds the ${SOURCE_LIMITS.cells.toLocaleString("en-US")} limit.`);
  }
  if (calls * wires * operations > SOURCE_LIMITS.callWork) {
    fail("Circuit is too large: too many user-defined gate calls for its size.");
  }
  return normalized;
}
