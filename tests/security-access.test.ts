import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as routeAdvice } from "@/app/api/v1/ai/route-advice/route";
import { GET as getPdf } from "@/app/api/v1/jobs/[id]/report/pdf/route";
import { GET as getReport } from "@/app/api/v1/jobs/[id]/report/route";
import { consumeAssistantQuota, consumeNarrativeQuota } from "@/lib/ai/limits";
import { demoJobs, type StoredJob } from "@/lib/qrouter/demo-store";
import { verifyInstallationOwnership } from "@/lib/qrouter/github";
import { getCachedPdf, resetReportCaches } from "@/lib/qrouter/report";
import { reportCacheKey } from "@/lib/qrouter/report/cache";
import { config, middleware } from "@/middleware";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GitHub installation linking", () => {
  beforeAll(() => {
    process.env.GITHUB_APP_CLIENT_ID = "test-client";
    process.env.GITHUB_APP_CLIENT_SECRET = "test-secret";
  });

  const INSTALLATION = 42;
  const personal = (accountId: number) => ({ id: INSTALLATION, account: { id: accountId, login: "octo", type: "User" } });
  const organization = { id: INSTALLATION, account: { id: 900, login: "acme", type: "Organization" } };

  function github(pages: unknown[][], membership?: { status: number; body?: unknown }) {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname === "/login/oauth/access_token") return Response.json({ access_token: "user-token" });
      if (url.pathname === "/user/installations") return Response.json({ installations: pages[Number(url.searchParams.get("page")) - 1] ?? [] });
      if (url.pathname === "/user") return Response.json({ id: 7 });
      if (url.pathname === "/user/memberships/orgs/acme" && membership) return Response.json(membership.body ?? {}, { status: membership.status });
      return new Response(null, { status: 404 });
    }));
  }

  const verify = () => verifyInstallationOwnership("code", INSTALLATION);

  it("links a personal installation only for that account", async () => {
    github([[personal(7)]]);
    expect(await verify()).toBe(true);
    github([[personal(8)]]);
    expect(await verify()).toBe(false);
  });

  it("links an organization installation only for an active owner", async () => {
    github([[organization]], { status: 200, body: { state: "active", role: "admin" } });
    expect(await verify()).toBe(true);
    for (const membership of [
      { status: 200, body: { state: "active", role: "member" } },
      { status: 200, body: { state: "pending", role: "admin" } },
      { status: 403 },
      { status: 404 },
    ]) {
      github([[organization]], membership);
      expect(await verify()).toBe(false);
    }
  });

  it("looks past the first page and refuses unlisted installations", async () => {
    const others = Array.from({ length: 100 }, (_, index) => ({ id: 1000 + index, account: { id: 7, type: "User" } }));
    github([others, [personal(7)]]);
    expect(await verify()).toBe(true);
    github([[]]);
    expect(await verify()).toBe(false);
  });
});

describe("assistant quota for advice and reports", () => {
  const demo = { organizationId: "demo", userId: null, apiKeyId: "demo", demo: true };
  const QASM = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;';

  function authed(url: string, init: RequestInit = {}) {
    return new Request(url, { ...init, headers: { authorization: "Bearer qci_test_local_development", "content-type": "application/json" } });
  }
  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  function completedJob(id: string) {
    demoJobs.set(id, {
      id, organization_id: "demo", name: "quota fixture", input_format: "openqasm2", source: QASM, shots: 100,
      target: "qci-aer-gpu", routing_mode: "balanced", status: "completed", selected_backend_id: "qci-aer-gpu",
      analysis: { qubits: 2, depth: 3, gates: 5, twoQubitGates: 1, classicalBits: 2, measurements: 2, complexity: "light", gateCounts: { h: 1, cx: 1 } },
      quote: { providerCost: 0, transpilerFee: 0, platformFee: 0, total: 0, currency: "usd" },
      result: { counts: { "00": 52, "11": 48 }, probabilities: { "00": 0.52, "11": 0.48 }, shots: 100, backend: "qci-aer-gpu", metadata: { bit_order: "q0_right" } },
      created_at: "2026-09-14T00:00:00.000Z", updated_at: "2026-09-14T00:00:02.000Z", completed_at: "2026-09-14T00:00:02.000Z",
    } as unknown as StoredJob);
    return id;
  }

  const model = vi.fn(async () => Response.json({
    model: "test/main-model",
    choices: [{ message: { content: "The two outcomes are close to evenly split." } }],
    usage: { total_tokens: 40 },
  }));

  beforeAll(() => {
    delete process.env.GEMINI_API_KEY;
    process.env.VULTR_INFERENCE_API_KEY = "test-inference-key";
    process.env.VULTR_INFERENCE_BASE_URL = "https://inference.test/v1";
    process.env.VULTR_MAIN_MODEL = "test/main-model";
  });
  afterAll(() => {
    delete process.env.VULTR_INFERENCE_API_KEY;
    delete process.env.VULTR_INFERENCE_BASE_URL;
    delete process.env.VULTR_MAIN_MODEL;
    resetReportCaches();
    for (const id of demoJobs.keys()) if (id.startsWith("quota-")) demoJobs.delete(id);
  });

  async function report(id: string) {
    const response = await getReport(authed(`http://localhost/api/v1/jobs/${id}/report`), params(id));
    expect(response.status).toBe(200);
    return response.json();
  }

  it("writes a report narrative once and serves the cached copy afterwards", async () => {
    vi.stubGlobal("fetch", model);
    model.mockClear();
    const id = completedJob("quota-cached");
    const { narrative } = await report(id);
    expect(narrative.model).toBe("test/main-model");
    expect((await report(id)).narrative.model).toBe("test/main-model");
    expect(model).toHaveBeenCalledTimes(1);

    await getPdf(authed(`http://localhost/api/v1/jobs/${id}/report/pdf`), params(id));
    expect(getCachedPdf(reportCacheKey(id, narrative.resultHash))).toBeDefined();
  });

  it("does not use up assistant messages when results are opened", async () => {
    vi.stubGlobal("fetch", model);
    model.mockClear();
    // More views than the 40 assistant messages a window allows.
    for (let view = 0; view < 45; view += 1) await report(completedJob(`quota-view-${view}`));
    expect(model).toHaveBeenCalledTimes(45);
    expect((await consumeAssistantQuota(demo)).allowed).toBe(true);
  });

  it("keeps refusing advice, and still writes summaries, once the assistant quota is spent", async () => {
    vi.stubGlobal("fetch", model);
    while ((await consumeAssistantQuota(demo)).allowed) { /* spend the window */ }
    model.mockClear();

    const advice = await routeAdvice(authed("http://localhost/api/v1/ai/route-advice", { method: "POST", body: JSON.stringify({ circuit: QASM, shots: 100 }) }));
    const body = await advice.json();
    expect(advice.status).toBe(200);
    expect(body).toMatchObject({ advice_source: "qci-engine", decision: { selected: expect.anything() } });
    expect(body.advice).toBeTruthy();
    expect(JSON.stringify(body.commentary_warnings)).toContain("Assistant quota reached");
    expect(model).not.toHaveBeenCalled();

    expect((await report(completedJob("quota-apart"))).narrative.model).toBe("test/main-model");
  });

  it("falls back to the engine's own text once the summary budget is spent", async () => {
    vi.stubGlobal("fetch", model);
    while (await consumeNarrativeQuota(demo)) { /* spend the window */ }
    model.mockClear();

    const id = completedJob("quota-spent");
    expect((await report(id)).narrative).toMatchObject({ source: "qci-engine", model: "qci-engine" });

    const pdf = await getPdf(authed(`http://localhost/api/v1/jobs/${id}/report/pdf`), params(id));
    expect(pdf.status).toBe(200);
    const { narrative } = await report(id);
    expect(getCachedPdf(reportCacheKey(id, narrative.resultHash))).toBeUndefined();
    expect(model).not.toHaveBeenCalled();
  });
});

describe("same-origin rule for cookie-authenticated API writes", () => {
  const cookie = "sb-project-auth-token=value";

  async function status(headers: Record<string, string>, { path = "/api/v1/projects", method = "POST", origin = "https://qrouter.app" } = {}) {
    const response = await middleware(new NextRequest(`${origin}${path}`, { method, headers: { host: new URL(origin).host, ...headers } }));
    return response.status;
  }

  it("rejects writes from another origin, including sibling subdomains", async () => {
    expect(await status({ cookie, "sec-fetch-site": "same-site", origin: "https://qci.qrouter.app" })).toBe(403);
    expect(await status({ cookie, "sec-fetch-site": "cross-site", origin: "https://elsewhere.test" })).toBe(403);
    expect(await status({ cookie, origin: "https://qci.qrouter.app" })).toBe(403);
    expect(await status({ cookie, origin: "null" })).toBe(403);
    expect(await status({ cookie, origin: "https://elsewhere.test" }, { method: "DELETE", path: "/api/v1/webhooks/x.png" })).toBe(403);
  });

  it("allows the app's own pages, including in local development", async () => {
    expect(await status({ cookie, "sec-fetch-site": "same-origin", origin: "https://qrouter.app" })).toBe(200);
    expect(await status({ cookie, origin: "http://localhost:3000" }, { origin: "http://localhost:3000" })).toBe(200);
    expect(await status({ cookie, origin: "http://192.168.1.20:3000" }, { origin: "http://192.168.1.20:3000" })).toBe(200);
    expect(await status({ cookie, origin: "https://qrouter.app", "x-forwarded-host": "qrouter.app" }, { origin: "http://internal:3000" })).toBe(200);
  });

  it("leaves reads, Bearer callers and callers without a session alone", async () => {
    const foreign = { origin: "https://elsewhere.test", "sec-fetch-site": "cross-site" };
    expect(await status({ cookie, ...foreign }, { method: "GET" })).toBe(200);
    expect(await status({ cookie, ...foreign, authorization: "Bearer qci_live_x" })).toBe(200);
    expect(await status(foreign, { path: "/api/billing/webhook" })).toBe(200);
    expect(await status({ cookie })).toBe(200);
  });

  it("runs on every API path", () => {
    expect(config.matcher).toContain("/api/:path*");
  });
});
