import { afterEach, describe, expect, test, vi } from "vitest";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { getBackend } from "@/lib/qrouter/catalog";
import { createCircuit } from "@/lib/qrouter/circuit";
import { evaluateParam, expandDialects, forEngine } from "@/lib/qrouter/dialects";
import { simulateCircuit } from "@/lib/qrouter/simulator";
import { analysisFromTranspilation, transpileForBackend } from "@/lib/qrouter/transpiler";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const program = (definition: string, call: string, include = true) =>
  `OPENQASM 2.0;\n${include ? 'include "qelib1.inc";\n' : ""}${definition}\nqreg q[2];\ncreg c[2];\nU(pi,0,pi) q[0];\n${call}\nmeasure q -> c;\n`;

/** Runs a program the way the website does when no compiler service is configured. */
async function states(source: string) {
  vi.stubEnv("QROUTER_COMPILER_URL", "");
  vi.stubEnv("VULTR_SIMULATOR_URL", "");
  const compiled = await transpileForBackend(getBackend("qci-aer-gpu")!, analyzeCircuit(source, "openqasm2"));
  return Object.keys(simulateCircuit(analysisFromTranspilation(compiled), 100).counts);
}

describe("a program's own gate keeps its meaning when it shares a built-in gate's name", () => {
  const builtIn = Object.keys((createCircuit() as unknown as { basicGates: Record<string, unknown> }).basicGates)
    .filter((name) => /^[a-z]\w*$/.test(name) && !["measure", "reset", "barrier"].includes(name));
  const standard = ["p", "u", "u0", "r", "sx", "sxdg", "ecr", "cp", "cy", "csx", "cu", "dcx", "rxx", "rzz", "ccz", "gpi", "ms"];

  // Every name is redefined as a plain X or a plain CNOT, so the answer is always 11.
  test.each([...new Set([...builtIn, ...standard])])("%s", async (name) => {
    expect(await states(program(`gate ${name} a { U(pi,0,pi) a; }`, `${name} q[1];`))).toEqual(["11"]);
    expect(await states(program(`gate ${name} a,b { CX a,b; }`, `${name} q[0],q[1];`))).toEqual(["11"]);
  });

  test("a program without the standard include", async () => {
    expect(await states(program("gate z a { U(pi,0,pi) a; }", "z q[1];", false))).toEqual(["11"]);
  });

  test("an ordinary gate name is left as written", () => {
    expect(analyzeCircuit(program("gate bell a,b { h a; cx a,b; }", "bell q[0],q[1];"), "openqasm2").normalizedQasm2).toMatch(/gate bell a,b/);
  });

  const header = 'OPENQASM 2.0;\ninclude "qelib1.inc";\n';
  const one = (definitions: string, calls: string, include = true) =>
    `OPENQASM 2.0;\n${include ? 'include "qelib1.inc";\n' : ""}${definitions}\nqreg q[1];\ncreg c[1];\n${calls}\nmeasure q -> c;\n`;

  // The simulator reads gate parameters by name and in order of appearance, so these are copied with the values filled in.
  test.each([
    ["a parameter called phi", "gate rz(phi) a { u1(phi) a; }", "h q[0];\nrz(pi) q[0];\nh q[0];", "1"],
    ["parameters called e, i and tau", "gate ry(e,i,tau) a { U(e-i+tau,0,0) a; }", "ry(pi,2,2) q[0];", "1"],
    ["a body that uses parameters out of order", "gate u3(theta,phi,lambda) a { u1(lambda) a; ry(theta) a; u1(phi) a; }", "u3(pi,0,0) q[0];", "1"],
    ["a parameter called gamma", "gate ry(gamma) a { U(gamma,0,0) a; }", "ry(pi) q[0];", "1"],
    ["an ordinary gate name with a parameter", "gate turn(phi) a { ry(phi) a; }", "turn(pi) q[0];", "1"],
    ["a parameter passed on to another gate", "gate half(phi) a { ry(phi/2) a; }\ngate twice(theta) a { half(theta) a; half(theta) a; }", "twice(pi) q[0];", "1"],
    ["functions and powers", "gate turn(x) a { ry(sqrt(x^2)*cos(0)) a; }", "turn(pi) q[0];", "1"],
    ["a barrier in the body", "gate x a { barrier a; U(pi,0,pi) a; }", "x q[0];", "1"],
  ])("%s", async (_name, definitions, calls, expected) => {
    expect(await states(one(definitions, calls))).toEqual([expected]);
  });

  test("qelib1's own u2 pasted in place of the include", async () => {
    const definitions = "gate u2(phi,lambda) a { U(pi/2,phi,lambda) a; }\ngate h a { u2(0,pi) a; }";
    expect(await states(one(definitions, "h q[0];\nh q[0];", false))).toEqual(["0"]);
  });

  test("a gate of the program's own called my_swap stays apart from its swap", async () => {
    const definitions = "gate my_swap a,b { CX a,b; CX b,a; CX a,b; }\ngate swap a,b { CX a,b; }";
    expect(await states(program(definitions, "my_swap q[0],q[1];"))).toEqual(["10"]);
    expect(await states(program(definitions, "swap q[0],q[1];"))).toEqual(["11"]);
  });

  test("a body sees only the gates defined before it", async () => {
    const source = one("gate flip a { x a; }\ngate x a { id a; }", "flip q[0];", false);
    expect(expandDialects(source)).toMatch(/gate flip a \{\nx a;\n\}/);
  });

  test("a condition and a broadcast carry over to every call", () => {
    const source = `${header}gate swap a,b { CX a,b; }\nqreg q[1];\nqreg r[2];\ncreg c[1];\nif(c==1) swap q[0],r;`;
    expect(expandDialects(source)).toContain("if(c==1) qg_0_swap q[0],r;");
    expect(forEngine(expandDialects(source))).toContain("if(c==1) qg_0_swap q[0],r[0];\nif(c==1) qg_0_swap q[0],r[1];");
  });

  test.each([["1", ["11"]], ["0", ["01"]]])("a gate of its own under a condition that is %s", async (value, expected) => {
    const source = `${header}gate z(t) a { ry(t) a; }\nqreg q[2];\ncreg c[1];\ncreg d[2];\nx q[0];\nmeasure q[0] -> c[0];\nif(c==${value}) z(pi) q[1];\nmeasure q -> d;\n`;
    expect(await states(source)).toEqual(expected);
  });

  test("an OpenQASM 3 program's own cnot, next to the built-in cx", async () => {
    const source = (definition: string, calls: string) =>
      `OPENQASM 3.0;\ninclude "stdgates.inc";\n${definition}\nqubit[2] q;\nbit[2] c;\nx q[0];\n${calls}\nc = measure q;\n`;
    const run = async (text: string) => {
      vi.stubEnv("QROUTER_COMPILER_URL", "");
      vi.stubEnv("VULTR_SIMULATOR_URL", "");
      const compiled = await transpileForBackend(getBackend("qci-aer-gpu")!, analyzeCircuit(text, "openqasm3"));
      return Object.keys(simulateCircuit(analysisFromTranspilation(compiled), 100).counts);
    };
    expect(await run(source("gate cnot a,b { cx a,b; }", "cnot q[0],q[1];"))).toEqual(["11"]);
    expect(await run(source("gate cnot a,b { CX b,a; }", "cx q[0],q[1];"))).toEqual(["11"]);
  });

  test("nested definitions that would expand without end are refused", () => {
    const layers = Array.from({ length: 24 }, (_, index) => `gate g${index + 1} a { g${index} a; g${index} a; }`).join("\n");
    expect(() => analyzeCircuit(one(`gate g0 a { x a; x a; }\n${layers}`, "g24 q[0];"), "openqasm2")).toThrow(/too large/);
  });

  test.each([["a built-in gate", "", "cx"], ["a gate of its own", "gate both a,b { cx a,b; }", "both"]])(
    "%s applied from one qubit to a whole register reaches every qubit", async (_name, definitions, gate) => {
      const source = `${header}${definitions}\nqreg q[1];\nqreg r[2];\ncreg c[2];\nx q[0];\n${gate} q[0],r;\nmeasure r -> c;\n`;
      expect(await states(source)).toEqual(["111"]);
    });

  const doubling = (name: string) => Array.from({ length: 24 }, (_, index) =>
    `gate g${index + 1}(t) a { g${index}(2*t) a; g${index}(2*t+1) a; }`).join("\n") + `\ngate last(t) a { ${name}(t) a; }`;

  test("copies of a gate with a built-in name stop at a limit", () => {
    expect(() => expandDialects(one(`gate z(t) a { rx(t) a; }\ngate g0(t) a { z(t) a; }\n${doubling("g24")}`, "last(1) q[0];")))
      .toThrow(/too many operations/);
  });

  test("a gate that only has parameters is left as written rather than refused", () => {
    const calls = Array.from({ length: 1_500 }, (_, index) => `turn(${index}) q[0];`).join("\n");
    const analysis = analyzeCircuit(one("gate turn(t) a { ry(t) a; }", calls), "openqasm2");
    expect(analysis.normalizedQasm2).toContain("gate turn(t) a");
    expect(analysis.normalizedQasm2).not.toContain("qg_");
  });

  test("a gate called often stays one definition", () => {
    const layer = `gate layer(t) a,b { ${"rz(t) a; cx a,b; ".repeat(50)}}`;
    const source = `${header}${layer}\nqreg q[2];\ncreg c[2];\n${"layer(0.5) q[0],q[1];\n".repeat(200)}measure q -> c;\n`;
    const { normalizedQasm2, gateCounts } = analyzeCircuit(source, "openqasm2");
    expect(normalizedQasm2.length).toBeLessThan(source.length + 1_000);
    expect(gateCounts).not.toHaveProperty("qg_0_layer");
  });

  test.each(["U", "CX"])("a gate of its own called %s is counted at its real size", (name) => {
    const [arg, body] = name === "U" ? ["a", "x a; "] : ["a,b", "x a; "];
    const definitions = `gate ${name} ${arg} { ${body.repeat(199)}}\ngate g1 ${arg} { ${`${name} ${arg}; `.repeat(1_000)}}`;
    const source = `${header}${definitions}\nqreg q[2];\n${`g1 ${arg === "a" ? "q[0]" : "q[0],q[1]"};\n`.repeat(48)}`;
    expect(() => analyzeCircuit(source, "openqasm2")).toThrow(/too large/);
  });

  test.each([
    ["gphase in the body", "gate rz(t) a { gphase(-t/2); U(0,0,t) a; }", "h q[0];\nrz(pi) q[0];\nh q[0];", "1"],
    ["a number that ends in a dot", "gate ry(t) a { U(t*1.,0,0) a; }", "ry(2.*pi/2.) q[0];", "1"],
    ["the constant tau", "gate ry(t) a { U(t,0,0) a; }", "ry(tau/2) q[0];", "1"],
  ])("%s", async (_name, definitions, calls, expected) => {
    expect(await states(one(definitions, calls))).toEqual([expected]);
  });

  test("a very large angle keeps its value", () => {
    const analysis = analyzeCircuit(one("gate ry(t) a { U(t,0,0) a; }", "ry(1234567.5) q[0];"), "openqasm2");
    const probability = simulateCircuit(analysis, 4_000).probabilities["1"] ?? 0;
    expect(probability).toBeCloseTo(Math.sin(1234567.5 / 2) ** 2, 1);
  });

  test("one qubit applied to a register of one is not dropped", async () => {
    const source = `${header}qreg q[1];\nqreg r[1];\ncreg c[1];\nx q[0];\ncx q[0],r;\nmeasure r -> c;\n`;
    expect(await states(source)).toEqual(["11"]);
  });

  test("parameter expressions", () => {
    expect(evaluateParam("-2^2")).toBe(-4);
    expect(evaluateParam("2^-1")).toBe(0.5);
    expect(evaluateParam("sin(pi/2)+ln(exp(1))")).toBeCloseTo(2);
    expect(evaluateParam("e/2", new Map([["e", 3]]))).toBe(1.5);
    expect(() => evaluateParam("sqrt(-1)")).toThrow(/finite/);
    expect(() => evaluateParam("constructor(1)")).toThrow(/Could not evaluate/);
  });

  test("a built-in name used inside another gate's body", async () => {
    const definitions = "gate swap a,b { CX a,b; }\ngate both a,b { swap a,b; }";
    expect(await states(program(definitions, "both q[0],q[1];"))).toEqual(["11"]);
  });

  test("errors still use the name as written", () => {
    expect(() => analyzeCircuit(program("gate swap a,b { CX a,b; }", "swap q[0];"), "openqasm2")).toThrow(/"swap" expects 2/);
  });

  const range = (count: number) => Array.from({ length: count }, (_, index) => index);
  const size = (value: string) => Buffer.byteLength(value, "utf8");

  test("long names and wide gates cannot blow the rewritten program up", () => {
    const long = range(120).map((i) => `f${i}_`.padEnd(250, "z"));
    const short = range(120).map((i) => `a${i}`);
    const wires = range(120).map((i) => `q[${i}]`);
    const source = `${header}gate g(t) ${long} { rz(t) ${long[0]}; }\ngate m(x) ${short} {\n${range(10).map((j) => `g(x+${j}) ${short};`).join("\n")}\n}\n`
      + `qreg q[120];\ncreg c[1];\n${range(90).map((i) => `m(${i * 100}) ${wires};`).join("\n")}\nmeasure q[0] -> c[0];\n`;
    expect(size(analyzeCircuit(source, "openqasm2").normalizedQasm2)).toBeLessThanOrEqual(256_000);
  });

  test("a gate applied to a whole register cannot multiply without end", () => {
    const names = range(3).map((i) => `${"r".repeat(250)}${i}`);
    const formals = range(40).map((i) => `a${i}`);
    const args = ["w", ...range(39).map((i) => `${names[0]}[${i}]`)];
    const source = `${header}gate wide ${formals} { }\nqreg w[600];\nqreg ${names[0]}[600];\n${"wide " + args.join(",") + ";\n"}`;
    expect(() => analyzeCircuit(source, "openqasm2")).toThrow(/too large|exceeds/);
    expect(() => forEngine(expandDialects(source))).toThrow(/too large/);
  });

  test.each(["ryy", "rzx"])("a Qiskit export with many %s angles is still accepted", (name) => {
    const definition = `gate ${name}(param0) q0,q1 { h q1; cx q0,q1; rz(param0) q1; cx q0,q1; h q1; }`;
    const source = `${header}${definition}\nqreg q[4];\ncreg c[4];\n${range(1_100).map((i) => `${name}(${i / 1000}) q[${i % 3}],q[3];`).join("\n")}\nmeasure q -> c;\n`;
    const { normalizedQasm2 } = analyzeCircuit(source, "openqasm2");
    expect(normalizedQasm2).toContain(`gate ${name}(param0)`);
    expect(normalizedQasm2).not.toContain("qg_");
  });

  test("copies that would push a program past the size limit are not made", () => {
    const source = one("gate m(t) a { rz(t) a; }", "m(1) q[0];\n".repeat(21_000));
    const { normalizedQasm2 } = analyzeCircuit(source, "openqasm2");
    expect(normalizedQasm2).not.toContain("qg_");
    expect(size(normalizedQasm2)).toBeLessThanOrEqual(256_000);
  });

  test("a gate that must be copied past the size limit is refused with the reason", () => {
    const source = one("gate z a { U(pi,0,pi) a; }", "z q[0];\n".repeat(30_000));
    expect(() => analyzeCircuit(source, "openqasm2")).toThrow(/256 KB/);
  });

  // The definition Qiskit writes out for its own iswap, which the simulator also has.
  const iswap = "gate iswap q0,q1 { s q0; s q1; h q0; cx q0,q1; cx q1,q0; h q1; }";

  test.each([
    ["Qiskit's iswap", iswap],
    ["qelib1 pasted in place of the include", "gate u3(theta,phi,lambda) a { U(theta,phi,lambda) a; }\ngate u2(phi,lambda) a { U(pi/2,phi,lambda) a; }\ngate h a { u2(0,pi) a; }\ngate x a { u3(pi,0,pi) a; }\ngate cx c,t { CX c,t; }"],
    ["rz written as u1, which differs only by a phase", "gate rz(phi) a { u1(phi) a; }"],
  ])("%s is left to the simulator's own gate", (_name, definitions) => {
    expect(analyzeCircuit(one(definitions, "U(pi,0,pi) q[0];"), "openqasm2").normalizedQasm2).not.toContain("qg_");
  });

  test.each([
    ["parameters in another order", "gate u3(theta,phi,lambda) a { U(phi,theta,lambda) a; }"],
    ["a controlled gate turned around", "gate cz a,b { h b; cx a,b; h b; rz(0.001) a; }"],
    ["another number of qubits", "gate cx a { U(pi,0,pi) a; }"],
  ])("a definition with %s is not mistaken for the built-in gate", (_name, definitions) => {
    const source = `${header}${definitions}\nqreg q[2];\ncreg c[2];\nmeasure q -> c;\n`;
    expect(expandDialects(source)).not.toContain(`gate ${/gate (\w+)/.exec(definitions)![1]}`);
  });

  test("a large circuit of restated gates still runs on the built-in simulator", () => {
    const source = `${header}${iswap}\nqreg q[22];\ncreg c[22];\nx q[0];\n${range(21).map((i) => `iswap q[${i}],q[${i + 1}];`).join("\n")}\nmeasure q -> c;\n`;
    expect(Object.keys(simulateCircuit(analyzeCircuit(source, "openqasm2"), 50).counts)).toEqual(["1" + "0".repeat(21)]);
  });

  test("a program that already uses the private prefix keeps its names apart", async () => {
    const definitions = "gate qg_0_swap a,b { CX a,b; CX b,a; CX a,b; }\ngate swap a,b { CX a,b; }";
    expect(await states(program(definitions, "swap q[0],q[1];"))).toEqual(["11"]);
    expect(await states(program(definitions, "qg_0_swap q[0],q[1];"))).toEqual(["10"]);
  });

  test("text that looks like a definition inside a string is not scanned for long", () => {
    const source = `${header}qreg q[1];\nopaque "\u00e9gate a${" ".repeat(30_000)}";\nx q[0];\n`;
    const started = performance.now();
    try { expandDialects(source); } catch { /* only the time matters */ }
    expect(performance.now() - started).toBeLessThan(500);
  });

  test.each([
    ["a leading dot", "u3(-(.25/3),pi,0) q[0];", Math.sin(0.25 / 6) ** 2],
    ["a trailing dot", "ry(3.) q[0];", Math.sin(1.5) ** 2],
    ["tau", "ry(tau/8) q[0];", Math.sin(Math.PI / 8) ** 2],
    ["ln", "ry(ln(2+cos(pi))+1) q[0];", Math.sin(0.5) ** 2],
  ])("an angle written with %s is read correctly", (_name, call, expected) => {
    const probability = simulateCircuit(analyzeCircuit(one("", call), "openqasm2"), 20_000).probabilities["1"] ?? 0;
    expect(probability).toBeCloseTo(expected, 1);
  });

  test("compiled gate counts use the program's names", async () => {
    vi.stubEnv("QROUTER_COMPILER_URL", "http://compiler.invalid");
    const metrics = { qubits: 1, classicalBits: 1, depth: 2, gates: 3, twoQubitGates: 0, operations: { qg_0_turn: 1, qg_1_turn: 2, measure: 1 } };
    const source = one("gate turn(t) a { ry(t) a; }", "turn(1) q[0];\nturn(2) q[0];");
    vi.stubGlobal("fetch", async () => Response.json({ qasm: source, before: metrics, after: metrics, equivalent: true }));
    const result = await transpileForBackend(getBackend("qci-aer-gpu")!, analyzeCircuit(source, "openqasm2"));
    expect(result.compiler).toBe("qiskit");
    expect(result.before.operations).toEqual({ turn: 3, measure: 1 });
  });

  test("a mixed broadcast stays short for the compiler and is split for the simulator", () => {
    const calls = "cx anc[0], data;\n".repeat(500);
    const source = `${header}qreg anc[1];\nqreg data[20];\ncreg m[20];\nx anc[0];\n${calls}measure data -> m;\n`;
    const { normalizedQasm2, gateCounts } = analyzeCircuit(source, "openqasm2");
    expect(size(normalizedQasm2)).toBeLessThan(size(source) + 1_000);
    expect(gateCounts.cx).toBe(10_000);
  });

  test("a program with nothing to respell reaches the simulator unchanged", () => {
    const source = `${header}// a comment\nqreg q[2];\nrz(pi/2) q[0];\ncx q[0],q[1];\n`;
    expect(forEngine(source)).toBe(source);
  });

  test.each([["Rz", "a,b"], ["SWAP", "a,b"], ["H", "a,b"], ["Cx", "a,b"]])("its own gate written %s is its own", async (name, args) => {
    expect(await states(program(`gate ${name} ${args} { CX a,b; }`, `${name} q[0],q[1];`))).toEqual(["11"]);
  });

  test("its own gate called gphase is not skipped when gates are compared", async () => {
    const definitions = "gate gphase(t) a { U(pi,0,pi) a; }\ngate z a { U(0,0,pi) a; gphase(0) a; }";
    expect(await states(one(definitions, "z q[0];"))).toEqual(["1"]);
  });

  test("a restated gate built from a dialect gate still gets its values", async () => {
    const definitions = "gate crz(t) a,b { rz(t/2) b; rzz(-t/2) a,b; }";
    expect(await states(`${header}${definitions}\nqreg q[2];\ncreg c[2];\nx q[0];\ncrz(pi) q[0],q[1];\nmeasure q -> c;\n`)).toEqual(["01"]);
  });

  test.each([
    ["a capital E", "rz(0.3141592653589793E1) q[0];"],
    ["the pi letter", "rz(\u03c0) q[0];"],
    ["ln", "rz(pi*ln(euler)) q[0];"],
  ])("an angle written with %s reaches the simulator as a number", async (_name, turn) => {
    expect(await states(one("", `h q[0];\n${turn}\nh q[0];`))).toEqual(["1"]);
  });

  test.each(["Measure", "Reset", "Barrier"])("a gate named %s is still accepted", async (name) => {
    expect(await states(program(`gate ${name} a { U(pi,0,pi) a; }`, `${name} q[1];`))).toEqual(["11"]);
  });

  test.each(["Pi", "PI"])("an angle written with %s reaches the simulator as a number", async (word) => {
    expect(await states(one("", `u3(${word},0,${word}) q[0];`))).toEqual(["1"]);
  });

  test.each(["gate f() a { U(pi,0,pi) a; }", "gate turn(\u03b8) a { U(0,0,\u03b8) a; }"])("%s is refused or run, never a crash", (definition) => {
    const source = one(definition, definition.startsWith("gate f") ? "f q[0];" : "turn(pi) q[0];");
    let failure: unknown;
    try { analyzeCircuit(source, "openqasm2"); } catch (error) { failure = error; }
    if (failure) expect((failure as Error).name).toBe("CircuitValidationError");
  });

  test("comparing gates has a limit for the whole program", () => {
    const names = ["cx", "cz", "cy", "ch", "swap", "iswap", "cs", "csdg", "ct", "ctdg", "cr2", "cr4", "cr8", "srswap", "csrn"];
    const definitions = `gate big a,b { ${"xy(1) a,b; ".repeat(126)}}\n${names.map((name) => `gate ${name} a,b { big a,b; }`).join("\n")}`;
    const started = performance.now();
    analyzeCircuit(`${header}${definitions}\nqreg q[2];\ncreg c[2];\nh q[0];\nmeasure q -> c;\n`, "openqasm2");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
