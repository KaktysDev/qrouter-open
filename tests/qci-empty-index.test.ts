import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from() {
      const query = {
        select: () => query, order: () => query,
        limit: async () => ({ data: [], error: null }),
      };
      return query;
    },
  }),
}));

import { getPublicQci, getQciView } from "@/lib/qci/v2/store";

describe("an index with no point yet", () => {
  it("says so in plain words, with no instruction to run anything", async () => {
    expect((await getQciView()).emptyReason).toBe("Nothing has been published yet.");
    expect((await getPublicQci()).emptyReason).toBe("Nothing has been published yet.");
  });
});
