import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { BACKENDS } from "@/lib/qrouter/catalog";
import { normalizeProviderResult } from "@/lib/qrouter/results";
import { transpileForBackend } from "@/lib/qrouter/transpiler";

const head = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nx q[0];\n';
const source = `${head}swap q[0],q[1];\nmeasure q -> c;`;
const moved = `${head}measure q[1] -> c[0];\nmeasure q[0] -> c[1];\n`;
const metrics = { qubits: 2, classicalBits: 2, depth: 2, gates: 1, twoQubitGates: 0, operations: { x: 1, measure: 2 } };

const compile = (backendId: string, logicalToPhysical: Record<string, number>) => {
  vi.stubEnv("QROUTER_COMPILER_URL", "http://compiler.invalid");
  vi.stubGlobal("fetch", async () => Response.json({ qasm: moved, before: metrics, after: metrics, equivalent: true, layout: { logicalToPhysical, routingPermutation: [] } }));
  const backend = BACKENDS.find((item) => item.id === backendId)!;
  return transpileForBackend(backend, analyzeCircuit(source, "openqasm2"));
};

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("a compiler that moves qubits", () => {
  it("is not trusted on a fully connected simulator", async () => {
    const result = await compile("qci-aer-gpu", { "0": 1, "1": 0 });
    expect(result.compiler).toBe("local");
    expect(result.qasm).toContain("swap q[0],q[1];");
  });

  it("is refused for fully connected hardware", async () => {
    await expect(compile("ionq-forte-1", { "0": 1, "1": 0 })).rejects.toThrow(/moved qubits|compiler service/i);
  });

  it("is accepted when every qubit stayed in place", async () => {
    const result = await compile("qci-aer-gpu", { "0": 0, "1": 1 });
    expect(result.compiler).toBe("qiskit");
  });
});

describe("answers read back from a hardware machine", () => {
  const meta = { result_coordinates: "physical_qubits", bit_order: "q0_left", key_encoding: "binary" };

  it("keeps a circuit qubit that an idle machine qubit's position would overwrite", () => {
    // Circuit qubits 0, 1 and 2 sit on machine qubits 1, 3 and 0. Machine qubit 2 is idle.
    const map = { bit_order: "q0_right" as const, result_coordinates: "physical_qubits" as const, key_encoding: "binary" as const, registers: [{ name: "c", width: 3 }],
      measurement_map: [{ qubit: 0, clbit: 0 }, { qubit: 1, clbit: 1 }, { qubit: 2, clbit: 2 }], layout: { logical_to_physical: { 0: 1, 1: 3, 2: 0 }, routing_permutation: [] }, result_types: ["counts" as const] };
    const out = normalizeProviderResult("rigetti-ankaa-3", { counts: { "0001": 10 }, metadata: { ...meta, bit_order: "q0_right" } }, 10, map as never);
    expect(out.counts).toEqual({ "100": 10 });
  });

  it("reads Amazon Braket's one-row-per-shot results", () => {
    const out = normalizeProviderResult("rigetti-ankaa-3", { measurements: [[1, 0], [1, 0], [0, 1]], measuredQubits: [0, 1], metadata: meta }, 3);
    expect(out.counts).toEqual({ "01": 2, "10": 1 });
    expect(out.metadata.normalized).toBe(true);
  });
});
