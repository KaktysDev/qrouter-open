import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  previous: [] as unknown[],
  written: [] as string[],
  runs: [] as Array<Record<string, unknown>>,
  observations: [] as unknown[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      // "today" is an equality read, "previous" a strictly-earlier one.
      let earlier = false;
      const query = {
        select: () => query,
        order: () => query,
        eq: () => (table === "provider_keys" ? Promise.resolve({ data: [{ provider: "ionq", encrypted_key: "x" }], error: null }) : query),
        lt: () => { earlier = true; return query; },
        limit: async () => ({ data: earlier ? db.previous : [{ index_date: "2026-12-26" }] }),
        upsert: async () => { db.written.push(table); return { error: null }; },
        insert: async (row: Record<string, unknown>) => { db.runs.push(row); return { error: null }; },
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/crypto", () => ({ decryptSecret: () => { throw new Error("wrong secret"); } }));
vi.mock("@/lib/qci/v2/collect", () => ({
  collectDeviceObservations: async () => ({ observations: db.observations, warnings: [], priceCardVersion: null }),
}));
vi.mock("@/lib/qci/v2/sources/factors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qci/v2/sources/factors")>()),
  collectFactors: async () => [{ id: "power", group: "energy", label: "Power", unit: "usd", observation: { value: 1 } }],
}));

import { computeIndexPoint } from "@/lib/qci/v2/compute";
import { refreshIndex } from "@/lib/qci/v2/refresh";
import type { DeviceObservation } from "@/lib/qci/v2/types";

const seen = (value: number) => ({ value, tier: "primary", source: "test", observedAt: "2026-12-25T00:00:00Z", fetchedAt: "2026-12-25T00:00:00Z", maxAgeDays: 30 });
const yesterday = computeIndexPoint({
  observations: [{
    id: "a:one", provider: "A", device: "one", modality: "superconducting", region: "us-east-1", usState: "NY",
    pricePerHour: seen(5000), priceBasis: "reservation-hour", qubits: seen(32), twoQubitError: seen(0.005),
    layerRate: seen(1000), online: { ...seen(1), value: true },
  } as unknown as DeviceObservation],
  factors: [], previousLedger: new Map(), previousLevel: null, today: "2026-12-25",
});
const now = new Date("2026-12-26T15:00:00Z");

describe("a refresh that observes nothing", () => {
  beforeEach(() => {
    db.previous = [{ index_date: "2026-12-25", level: yesterday.point.level, ledger: Object.fromEntries(yesterday.ledger) }];
    db.written = [];
    db.runs = [];
    db.observations = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("when forced, leaves today's published point alone and says why", async () => {
    const result = await refreshIndex({ force: true, now });
    expect(result).toMatchObject({ ok: true, wrote: false, reason: "stored provider keys could not be read" });
    expect(result.warnings).toContain("Stored key for ionq could not be read.");
    expect(db.written).toEqual([]);
    expect(db.runs).toEqual([expect.objectContaining({ wrote: false, reason: result.reason })]);
  });

  it("when forced without the stored keys, writes nothing even if a keyless source answered", async () => {
    db.observations = [{ id: "keyless:one" }];
    const result = await refreshIndex({ force: true, now });
    expect(result).toMatchObject({ ok: true, wrote: false, reason: "stored provider keys could not be read" });
    expect(db.written).toEqual([]);
  });

  it("when scheduled, still skips a day that already has a point", async () => {
    const result = await refreshIndex({ now });
    expect(result).toMatchObject({ wrote: false, skipped: true, reason: "already computed today" });
    expect(db.written).toEqual([]);
  });
});
