import { describe, expect, it, vi } from "vitest";

const published = vi.hoisted(() => ({
  hasData: true,
  usdPerQpuHour: 5317,
  changePct: 0,
  level: 940.6,
  costBasisPerHour: 1648.7,
  ts: "2026-12-22T14:27:51.000Z",
  machines: 1,
  providers: 1,
  coverage: 0.26,
  status: "provisional" as const,
  basket: [{ provider: "IBM", device: "example", usdPerHour: 5760, reportedToday: false }],
  series: [{ time: Date.UTC(2026, 11, 22, 14) / 1000, value: 5317, coverage: 0.26, status: "provisional" as const }],
}));

vi.mock("@/lib/qci/v2/store", () => ({ getPublicQci: vi.fn(async () => published) }));

import { GET } from "@/app/api/qci/route";
import { isQciHost, qciHostAction } from "@/lib/qci/host";

describe("open index data", () => {
  it("is readable from any origin and states its licence", async () => {
    const response = await GET(new Request("http://localhost/api/qci"));
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const body = await response.json();
    expect(body.license.id).toBe("CC-BY-4.0");
    expect(body.latest).toMatchObject({ usdPerQpuHour: 5317, coverage: 0.26, status: "provisional" });
    expect(body.basket).toEqual(published.basket);
  });

  it("downloads as CSV", async () => {
    const response = await GET(new Request("http://localhost/api/qci?format=csv"));
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(await response.text()).toBe(
      "date,usd_per_qpu_hour,coverage,status\n2026-12-22,5317,0.26,provisional\n",
    );
  });
});

describe("index subdomain", () => {
  const route = (pathname: string, method = "GET") =>
    qciHostAction({ pathname, search: "?a=1", method, siteUrl: "https://qrouter.app" });

  it("recognises only its own host prefix", () => {
    expect(isQciHost("qci.qrouter.app")).toBe(true);
    expect(isQciHost("qrouter.app")).toBe(false);
    expect(isQciHost(null)).toBe(false);
  });

  it("serves the index and its data, and nothing else", () => {
    expect(route("/")).toEqual({ kind: "rewrite", pathname: "/qci" });
    expect(route("/api/qci")).toEqual({ kind: "pass" });
    expect(route("/api/v1/jobs")).toEqual({ kind: "not_found" });
    expect(route("/api/qci", "POST")).toEqual({ kind: "pass" });
    expect(route("/dashboard", "POST")).toEqual({ kind: "not_found" });
    expect(route("/docs")).toEqual({ kind: "redirect", location: "https://qrouter.app/docs?a=1" });
  });

  it("cannot redirect to itself or to another site", () => {
    expect(qciHostAction({ pathname: "/docs", search: "", method: "GET", siteUrl: "https://qci.qrouter.app" })).toEqual({
      kind: "not_found",
    });
    expect(route("//evil.example/x")).toMatchObject({ kind: "redirect", location: expect.stringMatching(/^https:\/\/qrouter\.app\//) });
  });
});
