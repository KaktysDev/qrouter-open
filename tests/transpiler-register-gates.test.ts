import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { BACKENDS } from "@/lib/qrouter/catalog";
import { transpileForBackend } from "@/lib/qrouter/transpiler";

const simulator = BACKENDS.find((backend) => backend.id === "qci-aer-gpu")!;
const program = (body: string) => `OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\n${body}\nmeasure q -> c;\n`;

async function compile(body: string) {
  vi.stubEnv("QROUTER_COMPILER_URL", "");
  vi.stubEnv("VULTR_SIMULATOR_URL", "");
  return transpileForBackend(simulator, analyzeCircuit(program(body), "openqasm2"), { optimizationLevel: 2 });
}

describe("local compiler and whole-register gates", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["h q;", "x q;\ncx q[0],q[1];", "rz(pi/2) q;"])("keeps %j in the program that runs", async (body) => {
    const result = await compile(body);
    expect(result.qasm).toContain(body.split("\n")[0]);
    expect(result.after.gates).toBe(result.before.gates);
  });

  it("still optimizes a circuit that names each qubit", async () => {
    const result = await compile("x q[0];\nx q[0];\ncx q[0],q[1];");
    expect(result.after.gates).toBeLessThan(result.before.gates);
  });
});

describe("local optimizer input", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function compileProgram(source: string) {
    vi.stubEnv("QROUTER_COMPILER_URL", "");
    vi.stubEnv("VULTR_SIMULATOR_URL", "");
    const analysis = analyzeCircuit(`OPENQASM 2.0;\ninclude "qelib1.inc";\n${source}`, "openqasm2");
    return { analysis, result: await transpileForBackend(simulator, analysis, { optimizationLevel: 2 }) };
  }

  it.each([
    ["a second quantum register", "qreg a[1];\nqreg b[2];\ncreg c[1];\nx b[0];\nmeasure b[0] -> c[0];"],
    ["a parenthesised angle", "qreg q[1];\nrx(-(pi/2)) q[0];"],
    ["a function in an angle", "qreg q[1];\nrx(sqrt(2)) q[0];"],
    ["a power in an angle", "qreg q[1];\nrx(pi^2) q[0];"],
    ["a doubled minus", "qreg q[1];\nrx(1--2) q[0];"],
    ["a gate after a measurement", "qreg q[1];\ncreg c[2];\nmeasure q[0] -> c[0];\nx q[0];\nmeasure q[0] -> c[1];"],
  ])("runs a circuit with %s as written", async (_case, source) => {
    const { analysis, result } = await compileProgram(source);
    expect(result.qasm).toBe(analysis.normalizedQasm2);
  });

  it.each([
    ["more classical bits than qubits", "qreg q[1];\ncreg c[3];\nx q[0];\nmeasure q[0] -> c[2];", "creg c[3];", "measure q[0] -> c[2];"],
    ["fewer classical bits than qubits", "qreg q[3];\ncreg c[1];\nx q[2];\nmeasure q[2] -> c[0];", "creg c[1];", "measure q[2] -> c[0];"],
    ["crossed measurement targets", "qreg data[2];\ncreg out[2];\nx data[0];\nmeasure data[0] -> out[1];", "creg c[2];", "measure q[0] -> c[1];"],
  ])("keeps the measurement map with %s", async (_case, source, register, measurement) => {
    const { result } = await compileProgram(source);
    expect(result.verificationNote).toContain("Local all-to-all");
    expect(result.qasm).toContain(register);
    expect(result.qasm.match(/measure [^;]+;/g)).toEqual([measurement]);
  });
});
