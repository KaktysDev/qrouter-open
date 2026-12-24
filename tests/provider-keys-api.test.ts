// Who may save, check or remove a workspace's IonQ and IBM keys, and what the
// API is allowed to send back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/qrouter/auth";

const state = vi.hoisted(() => ({
  principal: null as unknown,
  role: "owner",
  rows: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase/config", () => ({ isSupabaseServiceConfigured: () => true, isSupabaseConfigured: () => true }));
vi.mock("@/lib/security/rate-limit", () => ({ consumeRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));
vi.mock("@/lib/qrouter/auth", async (original) => ({
  ...(await original<typeof import("@/lib/qrouter/auth")>()),
  resolvePrincipal: async () => state.principal,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(name: string) {
      const filters: Array<[string, unknown]> = [];
      let removing = false;
      const source = () => (name === "provider_credentials" ? state.rows : name === "organization_members" ? [{ role: state.role }] : []);
      const matching = () => source().filter((row) => filters.every(([column, value]) => !(column in row) || row[column] === value));
      const settle = () => {
        const found = matching();
        if (removing) for (const row of found) state.rows.splice(state.rows.indexOf(row), 1);
        return { data: found, error: null };
      };
      const query = {
        select: () => query,
        delete: () => { removing = true; return query; },
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        order: () => query,
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        upsert: async (input: Record<string, unknown>) => {
          const existing = state.rows.findIndex((row) => row.organization_id === input.organization_id && row.provider === input.provider);
          if (existing >= 0) state.rows.splice(existing, 1);
          state.rows.push({ ...input });
          return { error: null };
        },
        then: (resolve: (value: unknown) => unknown) => resolve(settle()),
      };
      return query;
    },
  }),
}));

import { GET as list } from "@/app/api/v1/provider-keys/route";
import { DELETE as remove, PUT as save } from "@/app/api/v1/provider-keys/[provider]/route";

const session: Principal = { organizationId: "org", userId: "user", apiKeyId: null, demo: false, scopes: [], environment: null };
const apiKey = (scopes: string[], environment: "live" | "test" = "live"): Principal => ({ organizationId: "org", userId: null, apiKeyId: "key", demo: false, scopes, environment });
const SECRET = "ionq-SECRET-abcdef123456";
const provider = (id: string) => ({ params: Promise.resolve({ provider: id }) });
const put = (body: unknown, id = "ionq") => save(new Request("http://localhost", { method: "PUT", body: JSON.stringify(body) }), provider(id));

beforeEach(() => {
  state.principal = session;
  state.role = "owner";
  state.rows.length = 0;
  vi.stubEnv("KEY_ENCRYPTION_SECRET", "test-only-secret-that-is-long-enough-1234");
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ key_name: "mine" })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("provider key routes", () => {
  it("saves a checked key and never sends it back", async () => {
    const saved = await put({ api_key: SECRET });
    expect(saved.status).toBe(200);
    const body = await saved.text();
    expect(body).toContain('"last4":"3456"');
    expect(body).not.toContain("SECRET");
    const listed = await (await list(new Request("http://localhost"))).text();
    expect(listed).toContain('"provider":"ionq"');
    expect(listed).not.toContain("SECRET");
    expect(listed).not.toContain(String(state.rows[0].secret_encrypted));
  });

  it("stores nothing when the provider refuses the key", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope " + SECRET, { status: 401 })));
    const response = await put({ api_key: SECRET });
    expect(response.status).toBe(422);
    const body = await response.text();
    expect(body).toContain("provider_key_rejected");
    expect(body).not.toContain("SECRET");
    expect(state.rows).toHaveLength(0);
  });

  it("does not echo a malformed key, or accept an unknown provider", async () => {
    const response = await put({ api_key: "has a SECRET space" });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("SECRET");
    expect((await put({ api_key: SECRET }, "braket")).status).toBe(404);
    expect((await put({ api_key: SECRET }, "ibm")).status).toBe(400); // IBM needs a CRN
  });

  it.each([
    ["an API key without the scope", apiKey(["jobs:read", "jobs:write"])],
    ["a test key, even with the scope", apiKey(["providers:write"], "test")],
    ["the local demo", { ...session, demo: true }],
  ])("refuses %s", async (_label, principal) => {
    state.principal = principal;
    expect((await put({ api_key: SECRET })).status).toBe(403);
    expect((await remove(new Request("http://localhost", { method: "DELETE" }), provider("ionq"))).status).toBe(403);
    expect(state.rows).toHaveLength(0);
  });

  it("lets only an owner or admin manage keys from the console", async () => {
    state.role = "developer";
    expect((await put({ api_key: SECRET })).status).toBe(403);
    state.role = "admin";
    expect((await put({ api_key: SECRET })).status).toBe(200);
  });

  it("lets a live key with the scope add and remove", async () => {
    state.principal = apiKey(["providers:write", "jobs:read"]);
    expect((await put({ api_key: SECRET })).status).toBe(200);
    expect((await remove(new Request("http://localhost", { method: "DELETE" }), provider("ionq"))).status).toBe(200);
    expect(state.rows).toHaveLength(0);
    expect((await remove(new Request("http://localhost", { method: "DELETE" }), provider("ionq"))).status).toBe(404);
  });
});
