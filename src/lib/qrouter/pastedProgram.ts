import type { ChatProposal } from "./chatProposals";

export const MAX_CHAT_MESSAGE = 8_000;
export const MAX_PASTED_PROGRAM = 256_000;

// The comment pattern cannot run past its own closing mark, so a hostile paste
// cannot make this backtrack.
const PROGRAM = /^(?:\s|\/\/[^\n]*\n|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*OPENQASM\s+([23])/;

/** A message that is an OpenQASM program needs no assistant, only a price. */
export function pastedProgram(message: string): ChatProposal | null {
  const match = PROGRAM.exec(message);
  if (!match) return null;
  return {
    name: "Circuit run",
    circuit: message,
    format: match[1] === "3" ? "openqasm3" : "openqasm2",
    shots: 1024,
    target: "auto",
    routing_mode: "balanced",
  };
}

/** Backticks are written as JSON escapes so a program cannot close the fence early. */
export const proposalMessage = (proposal: ChatProposal) =>
  `\`\`\`qrouter-proposal\n${JSON.stringify(proposal).replace(/`/g, "\\u0060")}\n\`\`\``;
