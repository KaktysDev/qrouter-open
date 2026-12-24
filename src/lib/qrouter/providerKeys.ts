// Adding, checking and removing a workspace's own IonQ or IBM key. A key is
// proven against the provider before it is stored, and is never sent back.

import { z } from "zod";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { UpstreamError } from "@/lib/security/upstream";
import { RateLimitError, requireWorkspaceRole, type Principal } from "./auth";
import { IONQ_MACHINES, verifyIonqKey } from "./hardware/ionq";
import { inspectIbmInstance, KEY_PROVIDERS, listOwnKeys, platformHardwareAllowed, readOwnKey, saveOwnKey, type KeyProvider, type StoredKey } from "./providerAccess";
import { RepositorySourceError } from "./repositories";
import { requireScope } from "./scopes";

const KEY_CHECKS_PER_HOUR = 20;

const apiKey = z.string().trim().min(8).max(512).regex(/^[\x21-\x7e]+$/, "The key has spaces or unreadable characters.");
const crn = z.string().trim().max(512).regex(/^crn:[A-Za-z0-9:/_.-]+$/, "An IBM instance CRN starts with crn: and has no spaces.");

export const keySchemas = {
  ionq: z.object({ api_key: apiKey }).strict(),
  ibm: z.object({ api_key: apiKey, crn }).strict(),
} satisfies Record<KeyProvider, z.ZodTypeAny>;

export function parseKeyProvider(value: string): KeyProvider {
  if ((KEY_PROVIDERS as readonly string[]).includes(value)) return value as KeyProvider;
  throw new RepositorySourceError("Own keys are supported for ionq and ibm.", 404, "unknown_provider");
}

/** A signed-in owner or admin, or a live API key that was given this scope. */
export async function requireKeyManager(principal: Principal): Promise<void> {
  if (principal.demo) throw new RepositorySourceError("Sign in to save provider keys; the local demo does not store them.", 403, "demo_unsupported");
  requireScope(principal, "providers:write");
  if (!principal.apiKeyId) return requireWorkspaceRole(principal, ["owner", "admin"]);
  if (principal.environment === "test") throw new RepositorySourceError("Test keys cannot manage provider keys.", 403, "insufficient_scope");
}

async function verify(provider: KeyProvider, input: { api_key: string; crn?: string }): Promise<StoredKey["config"]> {
  try {
    if (provider === "ionq") {
      await verifyIonqKey(input.api_key);
      return {};
    }
    const config = await inspectIbmInstance({ apiKey: input.api_key, crn: input.crn! });
    if (!config.devices?.length) throw new UpstreamError("IBM accepted the key, but this instance lists no machines.");
    return config;
  } catch (error) {
    if (error instanceof UpstreamError) throw new RepositorySourceError(error.message, 422, "provider_key_rejected");
    throw new RepositorySourceError("The provider could not be reached to check this key. Try again.", 502, "provider_unreachable");
  }
}

async function limitChecks(organizationId: string) {
  const decision = await consumeRateLimit(`provider-keys:${organizationId}`, KEY_CHECKS_PER_HOUR, 3600);
  if (!decision.allowed) throw new RateLimitError("Too many key checks in the last hour. Try again later.", decision.retryAfterSeconds);
}

export function describeKey(key: StoredKey) {
  return {
    provider: key.provider,
    last4: key.last4,
    verified_at: key.verified_at,
    updated_at: key.updated_at,
    machines: key.provider === "ionq" ? Object.keys(IONQ_MACHINES) : (key.config.devices ?? []).map((device) => device.name.replace(/_/g, "-")),
  };
}

export async function keyOverview(principal: Principal) {
  requireScope(principal, "jobs:read");
  if (principal.demo) return { object: "list" as const, data: [], platform_hardware: false };
  const [keys, platform] = await Promise.all([listOwnKeys(principal.organizationId), platformHardwareAllowed(principal.organizationId)]);
  return { object: "list" as const, data: keys.map(describeKey), platform_hardware: platform };
}

export async function storeKey(principal: Principal, provider: KeyProvider, input: { api_key: string; crn?: string }) {
  await requireKeyManager(principal);
  if (!process.env.KEY_ENCRYPTION_SECRET || process.env.KEY_ENCRYPTION_SECRET.length < 16) {
    throw new RepositorySourceError("This server cannot store keys: KEY_ENCRYPTION_SECRET is not set.", 503, "own_keys_unavailable");
  }
  await limitChecks(principal.organizationId);
  const config = await verify(provider, input);
  await saveOwnKey({ organizationId: principal.organizationId, userId: principal.userId, provider, apiKey: input.api_key, config });
  const saved = (await listOwnKeys(principal.organizationId)).find((key) => key.provider === provider);
  return saved ? describeKey(saved) : null;
}

/** Checks a saved key again and refreshes what is remembered about it. */
export async function recheckKey(principal: Principal, provider: KeyProvider) {
  await requireKeyManager(principal);
  await limitChecks(principal.organizationId);
  const key = await readOwnKey(principal.organizationId, provider);
  if (!key) throw new RepositorySourceError("No key is saved for this provider.", 404, "provider_key_missing");
  const config = await verify(provider, { api_key: key.apiKey, crn: key.config.crn });
  await saveOwnKey({ organizationId: principal.organizationId, userId: principal.userId, provider, apiKey: key.apiKey, config });
  const saved = (await listOwnKeys(principal.organizationId)).find((item) => item.provider === provider);
  return saved ? describeKey(saved) : null;
}
