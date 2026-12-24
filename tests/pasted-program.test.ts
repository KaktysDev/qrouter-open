import { describe, expect, it } from "vitest";
import { pastedProgram, proposalMessage } from "@/lib/qrouter/pastedProgram";
import { splitChatProposals } from "@/lib/qrouter/chatProposals";

describe("a pasted program", () => {
  it("is recognised behind comments and blank lines", () => {
    expect(pastedProgram("\n// mine\n/* two\n * lines */\nOPENQASM 3.0;\nqubit q;")?.format).toBe("openqasm3");
    expect(pastedProgram("OPENQASM 2.0;\nqreg q[1];")?.format).toBe("openqasm2");
  });

  it("is not confused with talk about programs", () => {
    expect(pastedProgram("what is OPENQASM 2?")).toBeNull();
    expect(pastedProgram("run a bell pair")).toBeNull();
  });

  it("answers quickly however many comment marks are pasted", () => {
    const started = Date.now();
    expect(pastedProgram("/**/".repeat(20_000) + "x")).toBeNull();
    expect(pastedProgram("/*".repeat(50_000))).toBeNull();
    expect(pastedProgram("\n".repeat(100_000) + "x")).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("comes back as a card carrying the program unchanged", () => {
    const source = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[1];\n// ``` not the end\nh q[0];';
    const { proposals } = splitChatProposals(proposalMessage(pastedProgram(source)!));
    expect(proposals).toHaveLength(1);
    expect(proposals[0].circuit).toBe(source);
  });
});
