import { BraketClient } from "@aws-sdk/client-braket";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateGeminiText } from "@/lib/ai/gemini";
import { createAIChatCompletion, describeAssistantFailure } from "@/lib/ai/inference";
import { getProvider } from "@/lib/providers";
import { analyzeCircuit } from "@/lib/qrouter/analyze";
import { BACKENDS } from "@/lib/qrouter/catalog";
import { slimJobForOwner } from "@/lib/qrouter/encoding";
import { getProviderStatus, submitToProvider } from "@/lib/qrouter/execution";
import { normalizeRepository } from "@/lib/qrouter/repositories";
import { transpileForBackend } from "@/lib/qrouter/transpiler";
import { redactSecrets } from "@/lib/security/log";

const bell = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;';
const PRIVATE = "account 123456789012 owner@example.test";
const reply = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "application/json" } });
const failure = async (work: Promise<unknown>) => work.then(() => { throw new Error("expected a failure"); }, (error: Error) => error);

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("execution provider failures", () => {
  const analysis = analyzeCircuit(bell, "openqasm2");

  it("names the provider and status, and logs the body server-side", async () => {
    vi.stubEnv("IONQ_API_KEY", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, JSON.stringify({ error: PRIVATE }))));
    const error = await failure(submitToProvider("ionq-forte-1", analysis, 10, "job", undefined, { access: { source: "platform" } }));
    expect(error.message).toContain("IonQ rejected the job (403)");
    expect(error.message).not.toContain("123456789012");
    expect(JSON.stringify(logged.mock.calls)).toContain("123456789012");
  });

  it("replaces SDK error text", async () => {
    vi.stubEnv("BRAKET_OUTPUT_BUCKET", "bucket");
    vi.spyOn(BraketClient.prototype, "send").mockImplementation(async () => {
      throw Object.assign(new Error("User: arn:aws:iam::123456789012:user/runner is not authorized"), {
        name: "AccessDeniedException", $metadata: { httpStatusCode: 403 },
      });
    });
    const error = await failure(submitToProvider("aws-sv1", analysis, 10, "job", undefined, { access: { source: "platform" } }));
    expect(error.message).toContain("Amazon Braket rejected the job (403 AccessDeniedException)");
    expect(error.message).not.toContain("123456789012");
  });

  it("does not quote an unreadable response", async () => {
    vi.stubEnv("IONQ_API_KEY", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`<html>${PRIVATE}`, { status: 200 })));
    const error = await failure(submitToProvider("ionq-forte-1", analysis, 10, "job", undefined, { access: { source: "platform" } }));
    expect(error.message).toBe("The provider returned an unreadable response.");
  });

  it("does not store a provider's own failure text", async () => {
    vi.stubEnv("IONQ_API_KEY", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, JSON.stringify({ status: "failed", failure: { error: PRIVATE } }))));
    await expect(getProviderStatus("ionq-forte-1", "job", { access: { source: "platform" } })).resolves.toEqual({ status: "failed", error: "IonQ reported that the job failed." });
  });

  it.each([0, 0.25])("keeps the cost a bridge reports for a failed job (%s)", async (actualProviderCost) => {
    vi.stubEnv("XANADU_EXECUTION_URL", "https://bridge.invalid");
    vi.stubEnv("XANADU_API_KEY", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, JSON.stringify({ status: "failed", error: PRIVATE, actualProviderCost }))));
    await expect(getProviderStatus("xanadu-borealis", "job", { access: { source: "platform" } })).resolves.toEqual({ status: "failed", error: "Xanadu reported that the job failed.", actualProviderCost });
  });

  it("replaces a bridge's text on other statuses too", async () => {
    vi.stubEnv("XANADU_EXECUTION_URL", "https://bridge.invalid");
    vi.stubEnv("XANADU_API_KEY", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, JSON.stringify({ status: "cancelled", error: PRIVATE, actualProviderCost: 0 }))));
    await expect(getProviderStatus("xanadu-borealis", "job", { access: { source: "platform" } })).resolves.toEqual({ status: "cancelled", error: "Xanadu reported a problem with the job.", actualProviderCost: 0 });
  });

  it("does not echo the compiler service's detail", async () => {
    vi.stubEnv("QROUTER_COMPILER_URL", "https://compiler.invalid");
    vi.stubGlobal("fetch", vi.fn(async () => reply(500, JSON.stringify({ detail: PRIVATE }))));
    const simulator = BACKENDS.find((backend) => backend.id === "qci-aer-gpu")!;
    const result = await transpileForBackend(simulator, analysis);
    expect(result.verificationNote).toContain("HTTP 500");
    expect(result.verificationNote).not.toContain("123456789012");
  });

  it("cleans stored attempt and event errors for the job owner", () => {
    const stored = "denied for arn:aws:iam::123456789012:user/runner";
    const job = slimJobForOwner({
      attempts: [{ attempt: 1, error: stored }],
      events: [{ type: "job.failed", payload: { error: { message: stored } } }],
    });
    expect(JSON.stringify(job)).not.toContain("123456789012");
  });
});

describe("assistant provider failures", () => {
  it("keeps upstream inference bodies out of the message", async () => {
    vi.stubEnv("VULTR_INFERENCE_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn(async () => reply(429, JSON.stringify({ error: { message: PRIVATE, code: "rate_limited" } }))));
    const error = await failure(createAIChatCompletion({ messages: [{ role: "user", content: "ping" }] }));
    expect(error.message).toContain("429");
    expect(describeAssistantFailure(error)).toContain("rate_limited");
    expect(describeAssistantFailure(error)).not.toContain("123456789012");
  });

  it("keeps upstream Gemini bodies out of the message", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, JSON.stringify({ error: { message: PRIVATE } }))));
    const error = await failure(generateGeminiText({ system: "s", turns: [{ role: "user", text: "hi" }] }));
    expect(error.message).toBe("Gemini request failed (403). The provider refused this deployment's access.");
  });

  it("redacts common credential and account identifier formats", () => {
    const samples = [
      `AIza${"a".repeat(35)}`,
      `sk-or-v1-${"b".repeat(32)}`,
      `AKIA${"C".repeat(16)}`,
      "arn:aws:iam::123456789012:user/runner",
      "crn:v1:bluemix:public:quantum-computing:us-east:a/abc123:def456::",
    ];
    const cleaned = redactSecrets(samples.join(" "));
    for (const sample of samples) expect(cleaned).not.toContain(sample);
  });
});

describe("provider connection test", () => {
  it("describes a rejected token without quoting any of it", async () => {
    const token = "headABCDEF.middlePAYLOAD.tailSIGNATURE";
    vi.stubGlobal("fetch", vi.fn(async () => reply(401, JSON.stringify({ error: PRIVATE }))));
    const result = await getProvider("quandela")!.testConnection!(token);
    expect(result.ok).toBe(false);
    for (const part of ["headAB", "NATURE", "123456789012"]) expect(result.message).not.toContain(part);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("headAB");
  });
});

describe("repository names", () => {
  it("rejects dot segments", () => {
    for (const value of ["../name", "owner/..", "./name", "owner/.", "https://github.com/owner/..git"]) {
      expect(() => normalizeRepository(value)).toThrow(/owner\/name/);
    }
    expect(normalizeRepository("owner/.github")).toBe("owner/.github");
  });
});
