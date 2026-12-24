import { afterEach, describe, expect, it, vi } from "vitest";

const upsert = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => ({ upsert }), rpc: async () => ({ data: true, error: null }) }) }));

afterEach(() => { vi.clearAllMocks(); });

describe("the public waitlist form", () => {
  it("never replaces an entry that is already there", async () => {
    const { POST } = await import("@/app/api/waitlist/route");
    const response = await POST(new Request("http://localhost/api/waitlist", {
      method: "POST",
      body: JSON.stringify({ name: "A Person", email: "someone@example.com", linkedin: "https://www.linkedin.com/in/someone", jobTitle: "Engineer",
        quantumExperience: "exploring", referralSource: "search" }),
    }));
    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.anything(), { onConflict: "email", ignoreDuplicates: true });
  });
});
