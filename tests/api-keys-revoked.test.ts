import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ demo: false }));

vi.mock("@/lib/qrouter/auth", async (original) => ({
  ...await original<typeof import("@/lib/qrouter/auth")>(),
  resolvePrincipal: async () => ({ organizationId: "org-1", userId: "user-1", apiKeyId: null, demo: session.demo, scopes: ["jobs:read"] }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const rows = [
      { id: "live", organization_id: "org-1", revoked_at: null },
      { id: "gone", organization_id: "org-1", revoked_at: "2026-12-01T00:00:00Z" },
    ];
    // Applies the filters the route asks for, like the database would.
    const query = (matching: Array<Record<string, unknown>>) => ({
      select: () => query(matching),
      eq: (column: string, value: unknown) => query(matching.filter((row) => row[column] === value)),
      is: (column: string, value: unknown) => query(matching.filter((row) => row[column] === value)),
      order: async () => ({ data: matching, error: null }),
    });
    return { from: () => query(rows) };
  },
}));

import { DELETE } from "@/app/api/v1/api-keys/[id]/route";
import { GET } from "@/app/api/v1/api-keys/route";

const request = () => new Request("http://localhost/api/v1/api-keys");

describe("revoked API keys", () => {
  beforeEach(() => { session.demo = false; });

  it("are left out of the list", async () => {
    const body = await (await GET(request())).json();
    expect(body.data.map((key: { id: string }) => key.id)).toEqual(["live"]);
  });

  it("does not claim to revoke the fixed demo key", async () => {
    session.demo = true;
    const response = await DELETE(request(), { params: Promise.resolve({ id: "demo" }) });
    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe("The local development key cannot be revoked.");
  });
});
