import { afterEach, describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { fetchUsElectricity } from "@/lib/qci/v2/sources/factors";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a refused factor request", () => {
  it("is logged without the API key from its address", async () => {
    vi.stubEnv("EIA_API_KEY", "not-a-real-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await fetchUsElectricity(["NY"])).toEqual([]);

    const text = logged.mock.calls.map((call) => call.map((part) => inspect(part)).join(" ")).join("\n");
    expect(text).toContain("HTTP 403");
    expect(text).not.toContain("not-a-real-key");
    expect(text).not.toContain("api_key");
  });
});
