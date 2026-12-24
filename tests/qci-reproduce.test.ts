// Recompute the published headline from the public data alone.
//
//   QCI_SOURCE=https://qrouter.app/api/qci npx vitest run tests/qci-reproduce.test.ts
//
// Without QCI_SOURCE nothing is fetched and only the offline example runs.
import { describe, expect, it } from "vitest";
import { capWeights, weightedGeoMean } from "@/lib/qci/v2/tornqvist";

type Basket = Array<{ provider: string; device: string; usdPerHour: number }>;

/** Weight each machine by its price, apply the caps, take the geometric mean. */
function headline(basket: Basket) {
  const id = (machine: Basket[number]) => `${machine.provider}:${machine.device}`;
  const weights = capWeights(basket.map((m) => ({ id: id(m), provider: m.provider, share: m.usdPerHour })));
  return weightedGeoMean(basket.map((m) => ({ id: id(m), value: m.usdPerHour })), weights);
}

const source = process.env.QCI_SOURCE;

describe("reproducing the index price", () => {
  it("is the price-weighted geometric mean of the basket", () => {
    const basket = [
      { provider: "a", device: "1", usdPerHour: 4000 },
      { provider: "b", device: "2", usdPerHour: 4000 },
      { provider: "c", device: "3", usdPerHour: 4000 },
      { provider: "d", device: "4", usdPerHour: 4000 },
    ];
    expect(headline(basket)).toBeCloseTo(4000, 6);
  });

  it.runIf(source)("matches the price published by QCI_SOURCE", async () => {
    const published = await (await fetch(source!)).json();
    const computed = headline(published.basket);
    console.log(`published ${published.latest.usdPerQpuHour}, recomputed ${computed.toFixed(2)}`);
    expect(Math.abs(computed - published.latest.usdPerQpuHour)).toBeLessThan(0.5);
  }, 30_000);
});
