// A circuit must run exactly as written or be refused. The parser underneath
// ignores what it does not recognise, so these cases are checked before it.

import { describe, expect, it } from "vitest";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { simulateCircuit } from "@/lib/qrouter/simulator";

const HEADER = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\n';
const program = (body: string) => `${HEADER}${body}\nmeasure q -> c;\n`;
const analyze = (body: string) => analyzeCircuit(program(body), "openqasm2");

describe("instructions that used to be dropped or misread", () => {
  it.each([
    ["RX(sqrt(4)) q[0];", 1],
    ["RZ(sin(1)) q[0]; x q[1];", 2],
    ["if(c==0) RX(cos(0)*pi) q[0];", 1],
    ["gate g(t) a { rx(t) a; }\ng(sqrt(4)) q[0];", 1],
    ["gate g1 a { x a; }\ngate g2 a { g1 a; }\ng2 q[0];", 1],
  ])("keeps every gate in %s", (body, gates) => {
    expect(analyze(body).gates).toBe(gates);
  });

  it("gives a capitalised gate with a function in its angle the same result", () => {
    const counts = simulateCircuit(analyze("RX(cos(0)*pi) q[0];"), 100).counts;
    expect(counts).toEqual({ "01": 100 });
  });

  it("says what is wrong with a program it cannot parse", () => {
    try {
      analyze("x q[0]\nh q[1];");
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify((error as { details?: string[] }).details ?? (error as Error).message)).not.toContain("[object Object]");
    }
  });

  it("leaves out a global phase, which cannot be measured", () => {
    expect(analyze("gphase(pi); x q[0];").gates).toBe(1);
  });
});

describe("instructions that are refused", () => {
  it.each([
    ["x r[0];", '"r" is not a declared qubit register'],
    ["cx q[0],r[0];", '"r" is not a declared qubit register'],
    ["x q[2];", "Index out of range"],
    ["measure q[0] -> z[0];", '"z" is not a declared classical register'],
    ["if(z==1) x q[0];", '"z" is not a declared classical register'],
    ["cx q[0];", "expects 2 qubit argument(s), received 1"],
    ["h q[0],q[1];", "expects 1 qubit argument(s), received 2"],
    ["ccx q[0],q[1];", "expects 3 qubit argument(s), received 2"],
    ["cx q[0],q[0];", "needs different qubits"],
    ["cx q,q;", "needs different qubits"],
    ["rx q[0];", "expects 1 parameter(s), received 0"],
    ["rx(1,2) q[0];", "expects 1 parameter(s), received 2"],
    ["h(1) q[0];", "expects 0 parameter(s), received 1"],
    ["rzz q[0],q[1];", "expects 1 parameter(s), received 0"],
    ["{ x q[0]; }", "Only gate definitions can use braces"],
    ["if(c==0) { x q[0]; }", "Only gate definitions can use braces"],
    ["gate g a,b { cx a,b; }\ng q[0];", "expects 2 qubit argument(s), received 1"],
    ["gate g(t) a { rx(t) a; }\ng q[0];", "expects 1 parameter(s), received 0"],
    ["gate g a { x b; }\ng q[0];", '"b" is not a qubit of this gate definition'],
    ["foo(sin(1)) q[0];", 'Gate "foo" is not supported'],
    ["x q[0]\nh q[1];", 'Missing ";" after "q[0]"'],
    ["x q[0] h q[1];", 'Missing ";" after "q[0]"'],
  ])("refuses %s", (body, message) => {
    expect(() => analyze(body)).toThrow(message);
  });
});
