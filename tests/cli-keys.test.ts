// `qrouter keys`: a provider key must never come from the command line, and
// must travel only in the request body.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli/src/cli.mjs";

const SECRET = "ionq-SECRET-abcdef123456";
let output = "";
let requests: Array<{ url: string; method: string; body: string }> = [];

beforeEach(() => {
  output = "";
  requests = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { output += String(chunk); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { output += String(chunk); return true; });
  vi.stubEnv("QROUTER_API_KEY", "qci_live_test_key_0000000000");
  vi.stubEnv("QROUTER_BASE_URL", "http://localhost:9999");
  vi.stubEnv("MY_IONQ_KEY", SECRET);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (url: string, init: RequestInit = {}) => {
    requests.push({ url: String(url), method: init.method ?? "GET", body: String(init.body ?? "") });
    if (String(url).endsWith("/api/v1/session")) return Response.json({ organization: { name: "Acme" }, backends: { ready: [] } });
    return Response.json({ provider: "ionq", last4: "3456", machines: ["ionq-simulator"] });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("qrouter keys", () => {
  it.each([
    [["keys", "add", "ionq", SECRET]],
    [["keys", "add", "ionq", "--api-key", SECRET]],
  ])("refuses a key on the command line: %s", async (argv) => {
    expect(await main(argv)).toBe(1);
    expect(requests).toHaveLength(0);
    expect(output).not.toContain("SECRET");
  });

  it("sends the key in the body only, and prints just its last four characters", async () => {
    expect(await main(["keys", "add", "ionq", "--from-env", "MY_IONQ_KEY"])).toBe(0);
    const sent = requests.find((request) => request.method === "PUT")!;
    expect(sent.url).toBe("http://localhost:9999/api/v1/provider-keys/ionq");
    expect(JSON.parse(sent.body)).toEqual({ api_key: SECRET });
    expect(requests.every((request) => !request.url.includes("SECRET"))).toBe(true);
    expect(output).toContain("3456");
    expect(output).not.toContain("SECRET");
  });

  it("needs a provider it knows", async () => {
    expect(await main(["keys", "remove", "braket"])).toBe(1);
    expect(requests).toHaveLength(0);
  });
});
