// Size and compute limits for submitted circuits: parsing, the built-in
// simulator and job re-dispatch.

import QuantumCircuit from "quantum-circuit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeCircuit, CircuitValidationError } from "@/lib/qrouter/analyze";
import { getBackend } from "@/lib/qrouter/catalog";
import { createCircuit } from "@/lib/qrouter/circuit";
import { evaluateParam } from "@/lib/qrouter/dialects";
import { dispatchJob, MAX_DISPATCH_RESUMES } from "@/lib/qrouter/dispatcher";
import { deriveRequirements, parseGateProgram, resetParseCache, workloadFromSource } from "@/lib/qrouter/encoding";
import type { GateDef, GateProgram, Stmt } from "@/lib/qrouter/encoding/types";
import * as execution from "@/lib/qrouter/execution";
import { prepareExecution } from "@/lib/qrouter/pipeline";
import { providerPrice } from "@/lib/qrouter/pricing";
import { assertSimulable, simulateCircuit } from "@/lib/qrouter/simulator";
import { guardSource } from "@/lib/qrouter/sourceGuard";

const HEADER = 'OPENQASM 2.0;\ninclude "qelib1.inc";\n';
const qasm = (body: string, qubits = 2) => `${HEADER}qreg q[${qubits}];\ncreg c[${qubits}];\n${body}`;
const analyze = (body: string, qubits = 2) => analyzeCircuit(qasm(body, qubits), "openqasm2");

/** g0 applies two gates; every later level applies the previous one twice. */
function chain(levels: number) {
  let source = "gate g0 a { x a; x a; }\n";
  for (let level = 1; level < levels; level += 1) source += `gate g${level} a { g${level - 1} a; g${level - 1} a; }\n`;
  return `${source}g${levels - 1} q[0];`;
}

afterEach(() => {
  resetParseCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("expansion limits", () => {
  const semantic = `OPENQASM 3.0; input float t; qubit[1] q; ${chain(40)}`;

  it("rejects deeply repeated definitions before expanding them", { timeout: 5_000 }, () => {
    expect(() => analyzeCircuit(semantic, "openqasm3")).toThrow(/operations after expansion/);
    expect(() => workloadFromSource(semantic, "openqasm3", 1024)).toThrow(/operations after expansion/);
    expect(() => parseGateProgram(qasm(chain(40), 1), "openqasm2")).toThrow(/operations after expansion/);
  });

  it("keeps modest nested definitions working", () => {
    const requirements = deriveRequirements(workloadFromSource(`OPENQASM 3.0; qubit[1] q; ${chain(8)}`, "openqasm3", 100));
    expect(requirements.limits.ops).toBe(256);
  });

  it("stops a requirement walk that would exceed the operation limit", { timeout: 5_000 }, () => {
    const call = (name: string): Stmt => ({ op: "gate", name, params: [], qubits: [{ register: "a", index: null }], modifiers: [] });
    const gate_defs: Record<string, GateDef> = {};
    for (let level = 0; level < 30; level += 1) {
      const inner = level === 0 ? "x" : `g${level - 1}`;
      gate_defs[`g${level}`] = { name: `g${level}`, params: [], args: ["a"], body: [call(inner), call(inner)] };
    }
    const program: GateProgram = { qubits: [{ name: "a", size: 1 }], clbits: [], params: [], body: [call("g29")], gate_defs };
    expect(() => deriveRequirements({ kind: "gate", program, shots: 1 })).toThrow(/too many operations/);
  });

  it.each([
    ["a register that is too wide", "qreg r[100000000];\nh r;", /qubits/],
    ["an index past the register", "x q[1000000000];", /Index out of range/],
    ["an index past an undeclared register", "x r[1000000000];", /Index out of range/],
    ["a classical index past the register", "measure q[0] -> c[1000000000];", /Index out of range/],
    ["too many statements", "x q[0];\n".repeat(20_000) + "x q;\n".repeat(16_000), /operations after expansion/],
    ["a gate used before its definition", "gate a x { b x; }\ngate b x { h x; }\na q[0];", /before it is defined/],
    ["a repeated definition", "gate a x { h x; }\ngate a x { h x; }\n", /more than once/],
    ["a definition in an unexpected place", "x q[0] gate a x { h x; }\n", /Malformed gate definition/],
    ["parameters that multiply", Array.from({ length: 10 }, (_, i) => i ? `gate p${i}(t) a { p${i - 1}(t+t) a; }` : "gate p0(t) a { rz(t+t) a; }").join("\n") + "\np9(0.1) q[0];", /parameters expand/],
    ["deeply nested parentheses", `rz(${"(".repeat(200)}1${")".repeat(200)}) q[0];`, /nested too deeply/],
    ["a long run of signs", `rz(${"-".repeat(500)}1) q[0];`, /nested too deeply/],
    ["deeply chained conditions", `${"if(c==1) ".repeat(200)}x q[0];`, /nested too deeply/],
    ["deeply nested blocks", `${"if(c==1) {".repeat(200)}x q[0];${"}".repeat(200)}`, /nested too deeply/],
    ["an over-long identifier", `${"a".repeat(1_000)} q[0];`, /too long/],
    ["an unterminated comment", "x q[0]; /*", /Unterminated/],
  ])("rejects %s", { timeout: 5_000 }, (_label, body, message) => {
    expect(() => analyze(body)).toThrow(CircuitValidationError);
    expect(() => analyze(body)).toThrow(message);
  });

  it("accepts the definitions exporters write", () => {
    const analysis = analyze(`
      gate u3(theta,phi,lambda) q { U(theta,phi,lambda) q; }
      gate u2(phi,lambda) q { u3(pi/2,phi,lambda) q; }
      gate h a { u2(0,pi) a; }
      gate bell a,b { h a; cx a,b; }
      bell q[0],q[1];
      measure q -> c;
    `);
    expect(analysis.measurements).toBe(2);
    expect(analysis.gates).toBeGreaterThan(0);
  });

  it("accepts large but ordinary circuits", { timeout: 30_000 }, () => {
    expect(analyze("x q[0];\nx q[1];\n".repeat(5_000)).gates).toBe(10_000);
    expect(analyze("h q;\nbarrier q;\nmeasure q -> c;", 156).qubits).toBe(156);
  });

  it("bounds parameter recursion", () => {
    expect(evaluateParam("-(pi/2)")).toBeCloseTo(-Math.PI / 2);
    expect(() => evaluateParam(`${"-".repeat(10_000)}1`)).toThrow(/nested too deeply/);
  });
});

describe("conditional circuits", () => {
  const conditionals = (width: number, count: number) =>
    `creg k[${width}];\n${Array.from({ length: count }, (_, i) => `if(k==${i % 7}) x q[1];`).join("\n")}`;

  it("counts a conditional gate once, however wide the register it tests", { timeout: 30_000 }, () => {
    expect(analyze(conditionals(64, 900)).gates).toBe(900);
    expect(() => guardSource(qasm(conditionals(4_000, 5_000)))).not.toThrow();
  });

  it("still counts every gate a conditional broadcast emits", () => {
    expect(() => guardSource(qasm("if(c==1) x q;\n".repeat(600), 100))).toThrow(/operations after expansion/);
  });

  const requirements = (body: string) => deriveRequirements(workloadFromSource(qasm(body), "openqasm2", 10));

  it("does not count conditions or definition calls as operations", { timeout: 30_000 }, () => {
    const body = `gate five a { x a; x a; x a; x a; x a; }\n${"if(c==1) five q[0];\n".repeat(9_000)}`;
    expect(requirements(body).limits.ops).toBe(45_000);
  });

  it("accepts many calls of nested definitions within the operation limit", { timeout: 30_000 }, () => {
    const definitions = "gate zx(t) a,b { h b; cx a,b; rz(t) b; cx a,b; h b; }\ngate echo a,b { zx(pi/4) a,b; x a; zx(-pi/4) a,b; }\n";
    expect(requirements(definitions + "echo q[0],q[1];\n".repeat(3_900)).limits.ops).toBe(42_900);
  });
});

describe("include statements", () => {
  it.each([
    'include"/etc/hostname";',
    "include '/etc/hostname';",
    'include /* note */ "/etc/hostname";',
    'include // note\n "/etc/hostname";',
    'INCLUDE "/etc/hostname";',
    'include "lib/qelib1.inc";',
    'include "qelib1.inc" ',
    'x q[0]include "other.inc";',
    "include other;",
  ])("rejects %j", (statement) => {
    expect(() => guardSource(`${HEADER}${statement}\nqreg q[1];`)).toThrow(/allow-list/);
    expect(() => analyzeCircuit(`${HEADER}${statement}\nqreg q[1];\nx q[0];`, "openqasm2")).toThrow(CircuitValidationError);
  });

  it("writes the standard includes one way and drops comments", () => {
    const out = guardSource("OPENQASM 2.0; include'qelib1.inc' ; include /* x */ \"stdgates.inc\"; // include \"/x\"\nqreg q[1];");
    expect(out).toBe('OPENQASM 2.0; include "qelib1.inc"; include "stdgates.inc";\nqreg q[1];');
    expect(guardSource(out)).toBe(out);
  });

  it("forwards no comment text from a dynamic program", () => {
    const analysis = analyzeCircuit('OPENQASM 3.0; // private note\ninclude "stdgates.inc"; input float t; qubit[1] q; rz(t) q[0];', "openqasm3");
    expect(analysis.normalizedQasm2).not.toContain("private note");
  });
});

describe("gate placement", () => {
  it("lays circuits out exactly as the library does", () => {
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 60; round += 1) {
      const qubits = 3 + random(4);
      let body = "gate g(t) a,b { rz(t) a; cx a,b; }\n";
      for (let step = 0; step < 20; step += 1) {
        const a = random(qubits);
        const b = (a + 1 + random(qubits - 1)) % qubits;
        body += [
          `x q[${a}];`, `cx q[${a}],q[${b}];`, `measure q[${a}] -> c[${a}];`, "barrier q;",
          `if(c==1) x q[${a}];`, `g(0.2) q[${a}],q[${b}];`, "h q;", "measure q -> c;",
        ][random(8)] + "\n";
      }
      const layouts = [new QuantumCircuit(), createCircuit()].map((circuit) => {
        circuit.importQASM(qasm(body, qubits), () => {}, false);
        const raw = circuit.exportRaw() as { program: Array<{ name: string; wires: number[] }> };
        return [circuit.numCols(), raw.program.map(({ name, wires }) => [name, wires])];
      });
      expect(layouts[1]).toEqual(layouts[0]);
    }
  });
});

describe("built-in simulator limits", () => {
  const ghz = (n: number) => qasm(`h q[0];\n${Array.from({ length: n - 1 }, (_, i) => `cx q[${i}],q[${i + 1}];`).join("\n")}\nmeasure q -> c;`, n);
  const run = (source: string, shots: number) => simulateCircuit(analyzeCircuit(source, "openqasm2"), shots);

  it("samples a million shots of a wide sparse circuit", { timeout: 30_000 }, () => {
    const result = run(ghz(20), 1_000_000);
    expect(Object.keys(result.counts).sort()).toEqual(["0".repeat(20), "1".repeat(20)]);
    expect(Object.values(result.counts).reduce((sum, count) => sum + count, 0)).toBe(1_000_000);
    expect(result.probabilities["0".repeat(20)]).toBeCloseTo(0.5, 2);
  });

  it("accepts wide sparse circuits that fit the handler budget", { timeout: 30_000 }, () => {
    const check = (n: number) => assertSimulable(analyzeCircuit(ghz(n), "openqasm2"), 1024);
    expect(() => check(26)).not.toThrow();
    expect(() => check(28)).toThrow(/s of compute/);
  });

  const builtIn = getBackend("qci-aer-gpu")!;
  const other = { ...builtIn, id: "second-simulator", displayName: "Second simulator" };
  const quote = (source: string, shots: number, target: string, backends = [builtIn]) => {
    vi.stubEnv("VULTR_SIMULATOR_URL", "");
    return prepareExecution({ backends, analysis: analyzeCircuit(source, "openqasm2"), shots, target, mode: "balanced", source, format: "openqasm2" });
  };
  const tooWide = qasm(`${Array.from({ length: 24 }, (_, i) => `h q[${i}];`).join("\n")}\nmeasure q -> c;`, 24);

  it("refuses at quote time what it would refuse to run", async () => {
    for (const target of ["qci-aer-gpu", "auto"]) {
      const refused = quote(tooWide, 10, target);
      await expect(refused).rejects.toThrow(CircuitValidationError);
      await expect(refused).rejects.toThrow(/state amplitudes/);
    }
    await expect(quote(ghz(20), 1_000, "qci-aer-gpu")).resolves.toMatchObject({ decision: { selected: { id: "qci-aer-gpu" } } });
  });

  it("routes past the built-in simulator when another backend can run the circuit", async () => {
    const { decision } = await quote(tooWide, 10, "auto", [builtIn, other]);
    expect(decision.selected.id).toBe("second-simulator");
    const skipped = decision.candidates.find((candidate) => candidate.backend.id === "qci-aer-gpu")!;
    expect(skipped.compatible).toBe(false);
    expect(skipped.rejectionReasons.join(" ")).toMatch(/state amplitudes/);
    await expect(quote(tooWide, 10, "qci-aer-gpu", [builtIn, other])).rejects.toThrow(/state amplitudes/);
  });

  it("keeps bit order and replay behaviour", () => {
    expect(run(qasm("x q[0];\nmeasure q -> c;"), 10).counts).toEqual({ "01": 10 });
    expect(run(qasm("x q[0];\nmeasure q[0] -> c[0];\nx q[1];\nmeasure q[1] -> c[1];"), 10).counts).toEqual({ "11": 10 });
  });

  it.each([
    ["too many amplitudes", qasm("h q;\nmeasure q -> c;", 24), 1, /state amplitudes/],
    ["too much compute", qasm("h q;\n" + "rx(0.1) q;\n".repeat(40) + "measure q -> c;", 16), 1, /s of compute/],
    ["too many wide gates", qasm("x q;\n".repeat(10), 30), 1, /s of compute/],
    ["too many replayed shots", qasm("h q[0];\nmeasure q[0] -> c[0];\nx q[1];"), 1_000_000, /replayed for every shot/],
    ["too many outcomes", qasm("h q;\nmeasure q -> c;", 18), 1_000_000, /distinct outcomes/],
  ])("refuses %s with a clear message", { timeout: 20_000 }, (_label, source, shots, message) => {
    expect(() => run(source, shots)).toThrow(CircuitValidationError);
    expect(() => run(source, shots)).toThrow(message);
  });
});

describe("unfinished dispatch attempts", () => {
  const backend = getBackend("qci-aer-gpu")!;
  const shots = 100;
  const cost = providerPrice(backend, shots).cost!;
  const job = {
    id: "job-1", organization_id: "org-1", input_format: "openqasm2" as const, source: qasm("h q[0];\nmeasure q -> c;"),
    shots, status: "dispatching" as const, selected_backend_id: backend.id, provider_job_id: null, quote_id: "quote-1",
    analysis: {} as never, failover_enabled: false, max_attempts: 1, execution_timeout_seconds: 60,
    execution_deadline_at: null, timeout_failover_pending: false,
    route_decision: {
      pricingVersion: "native-v2", selected: backend, providerBudget: cost, reservedTotal: 100,
      candidates: [{ backend, compatible: true, compiled: true, quoteBinding: "binding", estimatedProviderCost: cost, estimatedTotalCost: cost }],
    } as never,
  };

  function stub(resumes: number) {
    const writes: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const attempt = { attempt: 1, backend_id: backend.id, provider_job_id: null, status: "dispatching", request: { resumes, billing: { status: "unknown", estimated: cost } } };
    const chain = (data: unknown) => {
      const self: Record<string, unknown> = {};
      for (const name of ["select", "eq", "order"]) self[name] = () => self;
      self.maybeSingle = async () => ({ data: { id: "job-1" }, error: null });
      self.then = (resolve: (value: unknown) => unknown) => resolve({ data, error: null });
      return self;
    };
    const rpc = vi.fn(async () => ({ data: false, error: null }));
    const admin = {
      from: (table: string) => ({
        select: () => chain(table === "job_attempts" ? [attempt] : null),
        update: (payload: Record<string, unknown>) => { writes.push({ table, payload }); return chain(null); },
        insert: (payload: Record<string, unknown>) => { writes.push({ table, payload }); return chain(null); },
        upsert: async () => ({ error: null }),
      }),
      rpc,
    };
    return { admin: admin as never, writes, rpc };
  }

  it("fails the job once the retry allowance is used up", async () => {
    const submit = vi.spyOn(execution, "submitToProvider");
    const { admin, rpc } = stub(MAX_DISPATCH_RESUMES);
    await dispatchJob(admin, job);
    expect(submit).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("finalize_qrouter_job", expect.objectContaining({ p_status: "failed", p_error: expect.stringMatching(/did not finish/) }));
  });

  it("records the retry before doing any work", async () => {
    vi.spyOn(execution, "submitToProvider").mockRejectedValue(new Error("stop here"));
    const { admin, writes } = stub(0);
    await dispatchJob(admin, job);
    const attemptWrites = writes.filter((write) => write.table === "job_attempts").map((write) => write.payload);
    expect(attemptWrites[0]).toMatchObject({ request: { resumes: 1 } });
    for (const payload of attemptWrites) {
      if (payload.request) expect(payload.request).toMatchObject({ resumes: 1 });
    }
  });
});
