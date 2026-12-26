import { describe, expect, it } from "vitest";
import { priceWords } from "@/app/dashboard/providers/[id]/price";
import { describeProviderPricing } from "@/components/providers/pricing-display";
import { BACKENDS } from "@/lib/qrouter/catalog";
import type { NativePricing } from "@/lib/qrouter/types";

const now = Date.parse("2026-12-26T12:00:00Z");
const words = (nativePricing: NativePricing) => priceWords(describeProviderPricing({ ...BACKENDS[0], nativePricing }, now));

describe("provider page price", () => {
  it("hides QRouter's internal source and names a standing price plainly", () => {
    const price = words({ kind: "per-shot", usdPerTask: 0.002, usdPerShot: 0.000001, source: "qrouter://tariffs/simulator-v1", observedAt: "2026-09-29T00:00:00Z", validUntil: "9999-12-31T00:00:00Z", channel: "qrouter" });
    expect(price.details).toEqual([["Price checked", "2026-09-29"], ["Valid until", "No end date"]]);
    expect(price.estimate).toBe("$0.0030");
  });

  it("keeps a source a customer can open", () => {
    const price = words({ kind: "per-shot", usdPerTask: 0.3, usdPerShot: 0.000002, source: "https://provider.example/rates", observedAt: "2026-12-25T00:00:00Z", validUntil: "2026-12-27T00:00:00Z", channel: "rigetti" });
    expect(price.details).toContainEqual(["Source", "https://provider.example/rates"]);
  });

  it("says only that the price is unavailable when there is none", () => {
    expect(words({ kind: "unknown", reason: "No dated native rate is configured." }))
      .toEqual({ rate: "Price unavailable", estimate: "Unavailable", details: [] });
  });
});
