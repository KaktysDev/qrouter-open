import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createAdminClient, stripe } = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  stripe: {
    customers: { create: vi.fn(async () => ({ id: "cus_1" })) },
    setupIntents: { create: vi.fn(async () => ({ client_secret: "seti_secret" })) },
  },
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
vi.mock("@/lib/stripe", async (original) => ({
  ...await original<typeof import("@/lib/stripe")>(),
  getStripe: () => stripe,
}));
vi.mock("@/lib/qrouter/auth", async (original) => ({
  ...await original<typeof import("@/lib/qrouter/auth")>(),
  resolvePrincipal: async () => ({ organizationId: "org-1", userId: "user-1", apiKeyId: null, demo: false }),
  requireWorkspaceRole: async () => {},
}));

import { DELETE as disconnect } from "@/app/api/billing/disconnect/route";
import { POST as purchase } from "@/app/api/billing/purchase/route";
import { POST as setupIntent } from "@/app/api/billing/setup-intent/route";

const request = (method: string, body?: unknown) =>
  new Request("http://localhost/api/billing", { method, ...(body ? { body: JSON.stringify(body) } : {}) });

/** A workspace with no Stripe customer yet. */
function workspace() {
  const query = {
    select: () => query,
    update: () => query,
    eq: () => query,
    single: async () => ({ data: { name: "Lab", stripe_customer_id: null }, error: null }),
    then: (done: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(done),
  };
  return { from: () => query };
}

describe("billing routes", () => {
  beforeEach(() => {
    createAdminClient.mockReset().mockImplementation(workspace);
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "");
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["adding a card", () => setupIntent(request("POST"))],
    ["buying credits", () => purchase(request("POST", { amount: 50 }))],
    ["removing a card", () => disconnect(request("DELETE"))],
  ])("says plainly that %s is not available without Stripe", async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toBe("Buying credits is not available yet.");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("works as before once Stripe is configured", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "test-secret");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "test-publishable");

    const added = await setupIntent(request("POST"));
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ clientSecret: "seti_secret", publishableKey: "test-publishable" });
    expect((await disconnect(request("DELETE"))).status).toBe(204);
  });
});
