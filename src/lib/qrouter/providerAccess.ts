// Whose account pays for a run. Every machine except the built-in simulator
// belongs to a provider account, and a job reaches it in one of two ways:
//
//   own       the workspace saved its own IonQ or IBM key; the provider bills them
//   platform  this deployment's accounts, only when the server and the workspace
//             are both switched on (off by default), paid with QRouter credits
//
// Anything else is locked. The rule is applied when machines are listed for a
// request and again, fail-closed, when a job is sent, polled or cancelled.

import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseServiceConfigured } from "@/lib/supabase/config";
import { asUntypedClient } from "@/lib/supabase/untyped";
import type { Principal } from "./auth";
import { getBackend, isBuiltIn, lockMessage, platformHardwareOn } from "./catalog";
import { getIbmTopology, listIbmDevices, type IbmDevice, type IbmTopology } from "./hardware/ibm";
import { estimateIonqCost, IONQ_MACHINES } from "./hardware/ionq";
import { RepositorySourceError } from "./repositories";
import { compilerConfigured, requiresQiskitCompiler } from "./transpiler";
import type { Backend, CircuitAnalysis, NativePricing } from "./types";

export { isBuiltIn, platformHardwareOn };

export type KeyProvider = "ionq" | "ibm";
export const KEY_PROVIDERS: readonly KeyProvider[] = ["ionq", "ibm"];

export type ProviderAccess =
  | { source: "platform" }
  | { source: "own"; provider: "ionq"; apiKey: string }
  | { source: "own"; provider: "ibm"; apiKey: string; crn: string };

export interface StoredKey {
  provider: KeyProvider;
  last4: string;
  config: { crn?: string; devices?: IbmDevice[] };
  created_at: string;
  updated_at: string;
  verified_at: string | null;
}

export function keyProviderFor(backend: Pick<Backend, "provider">): KeyProvider | null {
  return backend.provider === "ionq" || backend.provider === "ibm" ? backend.provider : null;
}

const table = (name: string) => asUntypedClient(createAdminClient()).from(name);
const context = (organizationId: string, provider: KeyProvider) => `provider-credential:${organizationId}:${provider}`;

/** A server without the migration simply has no own keys and no entitlements. */
const missingTable = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";

function notSetUp(): never {
  throw new RepositorySourceError(
    "Own provider keys are not set up on this server yet. Apply supabase/migrations/20261224000000_own_provider_keys.sql.",
    503,
    "own_keys_unavailable",
  );
}

export async function listOwnKeys(organizationId: string): Promise<StoredKey[]> {
  if (!isSupabaseServiceConfigured()) return [];
  const { data, error } = await table("provider_credentials")
    .select("provider,last4,config,created_at,updated_at,verified_at")
    .eq("organization_id", organizationId)
    .order("provider");
  if (error) {
    if (missingTable(error)) return [];
    throw error;
  }
  return (data ?? []) as unknown as StoredKey[];
}

/** The decrypted credential, or null. Server-side use only; never serialise it. */
export async function readOwnKey(organizationId: string, provider: KeyProvider): Promise<{ apiKey: string; config: StoredKey["config"] } | null> {
  if (!isSupabaseServiceConfigured()) return null;
  const { data, error } = await table("provider_credentials")
    .select("secret_encrypted,config")
    .eq("organization_id", organizationId)
    .eq("provider", provider)
    .maybeSingle();
  if (error) {
    if (missingTable(error)) return null;
    throw error;
  }
  if (!data) return null;
  try {
    return { apiKey: decryptSecret(String(data.secret_encrypted), context(organizationId, provider)), config: (data.config ?? {}) as StoredKey["config"] };
  } catch {
    throw new RepositorySourceError(`The saved ${provider === "ibm" ? "IBM" : "IonQ"} key can no longer be read. Save it again.`, 409, "provider_key_unreadable");
  }
}

export async function saveOwnKey(input: {
  organizationId: string; userId: string | null; provider: KeyProvider; apiKey: string; config: StoredKey["config"];
}): Promise<void> {
  if (!isSupabaseServiceConfigured()) notSetUp();
  const now = new Date().toISOString();
  const { error } = await table("provider_credentials").upsert({
    organization_id: input.organizationId,
    provider: input.provider,
    secret_encrypted: encryptSecret(input.apiKey, context(input.organizationId, input.provider)),
    last4: input.apiKey.slice(-4),
    config: input.config,
    created_by: input.userId,
    updated_at: now,
    verified_at: now,
  }, { onConflict: "organization_id,provider" });
  if (error) {
    if (missingTable(error)) notSetUp();
    throw error;
  }
  await registerMachines((input.config.devices ?? []).map(ibmBackend).filter((backend) => !getBackend(backend.id)));
}

/** Jobs reference machines by id, so machines found on an instance need a row. */
async function registerMachines(machines: Backend[]) {
  if (!machines.length) return;
  const { error } = await table("backends").upsert(machines.map((machine) => ({
    id: machine.id, provider: machine.provider, display_name: machine.displayName, kind: machine.kind,
    qubits: machine.qubits, native_gates: machine.nativeGates.filter((gate) => gate !== "measure"),
  })), { onConflict: "id", ignoreDuplicates: true });
  if (error) throw error;
}

export async function deleteOwnKey(organizationId: string, provider: KeyProvider): Promise<boolean> {
  if (!isSupabaseServiceConfigured()) notSetUp();
  const { data, error } = await table("provider_credentials").delete()
    .eq("organization_id", organizationId).eq("provider", provider).select("provider");
  if (error) {
    if (missingTable(error)) notSetUp();
    throw error;
  }
  return Boolean(data?.length);
}

export async function platformHardwareAllowed(organizationId: string): Promise<boolean> {
  if (!platformHardwareOn() || !isSupabaseServiceConfigured()) return false;
  const { data, error } = await table("platform_hardware_access")
    .select("enabled").eq("organization_id", organizationId).maybeSingle();
  if (error) {
    if (missingTable(error)) return false;
    throw error;
  }
  return data?.enabled === true;
}

/** Runs on the workspace's key cost nothing here: the provider bills them directly. */
function ownKeyPricing(): NativePricing {
  return {
    kind: "per-shot", usdPerShot: 0, usdPerTask: 0, channel: "own-key",
    source: "billed by the provider to your own account", observedAt: "2026-01-01T00:00:00Z", validUntil: "9999-12-31T00:00:00Z",
  };
}

function onOwnKey(backend: Backend): Backend {
  return { ...backend, available: true, status: "online", lockReason: undefined, credentialSource: "own", nativePricing: ownKeyPricing() };
}

/** IBM machines come from the workspace's own instance, not from a fixed list. */
function ibmBackend(device: IbmDevice): Backend {
  const id = device.name.replace(/_/g, "-");
  const known = getBackend(id);
  const template = known ?? getBackend("ibm-fez")!;
  return {
    ...template,
    id,
    backendName: device.name,
    displayName: known?.displayName ?? `IBM ${device.name.replace(/^ibm_/, "").replace(/^\w/, (letter) => letter.toUpperCase())}`,
    qubits: device.qubits,
    status: device.status === "online" ? "online" : "offline",
    description: known?.description ?? `${device.qubits}-qubit IBM processor on your instance`,
  };
}

const topologies = new Map<string, { expiresAt: number; value: IbmTopology }>();

export function resetTopologyCache() {
  topologies.clear();
}

/** Standard gates the compiler may emit for an IBM machine; fractional gates need extra run options. */
const IBM_BASIS = new Set(["cx", "cz", "ecr", "id", "rz", "sx", "x"]);

async function withIbmTopology(backend: Backend, credential: { apiKey: string; crn: string }): Promise<Backend> {
  const name = backend.backendName!;
  const cacheKey = `${credential.crn}:${name}`;
  let cached = topologies.get(cacheKey);
  if (!cached || cached.expiresAt <= Date.now()) {
    try {
      cached = { expiresAt: Date.now() + 30 * 60_000, value: await getIbmTopology(credential, name) };
    } catch (error) {
      throw new RepositorySourceError(error instanceof Error ? error.message : "IBM did not describe this machine.", 502, "provider_error");
    }
    if (topologies.size >= 500) topologies.clear();
    topologies.set(cacheKey, cached);
  }
  const basis = cached.value.basisGates.filter((gate) => IBM_BASIS.has(gate));
  return {
    ...backend,
    qubits: cached.value.qubits,
    basisGates: [...basis, "measure"],
    nativeGates: [...basis, "measure"],
    connectivity: "custom",
    couplingMap: cached.value.couplingMap,
    // The compiler works from this map and needs no IBM account of its own.
    compilerProvider: "ibm-direct",
  };
}

function platformIbmCredential() {
  const apiKey = process.env.IBM_QUANTUM_TOKEN;
  const crn = process.env.IBM_QUANTUM_INSTANCE;
  return apiKey && crn ? { apiKey, crn } : null;
}

/**
 * The machines one request may use.
 *
 * - The built-in simulator is always there.
 * - A real machine is locked when the server has no compiler service, since no
 *   key would make it run.
 * - A machine reachable with the workspace's own key is available only when it
 *   is the named target, so automatic routing never spends the user's money.
 * - Everything else is available only if this deployment's hardware is open to
 *   the workspace.
 */
export async function backendsForRequest(principal: Principal, backends: Backend[], target: string, options: { listing?: boolean } = {}): Promise<Backend[]> {
  // Demo visitors keep the whole list, so a named machine still explains itself.
  if (principal.demo) return backends.map((backend) => isBuiltIn(backend.id) ? backend
    : { ...backend, available: false, lockReason: "sign in to run on this machine" });
  const [keys, platform] = await Promise.all([listOwnKeys(principal.organizationId), platformHardwareAllowed(principal.organizationId)]);
  const owned = new Map(keys.map((key) => [key.provider, key]));
  const ibmDevices = owned.get("ibm")?.config.devices ?? [];
  const catalogIds = new Set(backends.map((backend) => backend.id));
  const discovered = ibmDevices.map(ibmBackend).filter((backend) => !catalogIds.has(backend.id));

  const resolved = [...backends, ...discovered].map((backend): Backend => {
    if (isBuiltIn(backend.id)) return backend;
    if (!compilerConfigured() && requiresQiskitCompiler(backend)) {
      return { ...backend, available: false, lockReason: "this server has no compiler service for real machines yet" };
    }
    const provider = keyProviderFor(backend);
    const hasKey = provider !== null && owned.has(provider);
    // With their own key, a user can only reach the IBM machines their instance lists.
    const reachable = provider !== "ibm" || ibmDevices.some((device) => device.name === backend.backendName);
    if (hasKey && reachable && (options.listing || target === backend.id)) return onOwnKey(backend);
    if (platform && catalogIds.has(backend.id)) return backend;
    const lockReason = hasKey && reachable ? "runs on your own key when you name it as the target" : lockMessage(backend);
    return { ...backend, available: false, lockReason };
  });

  return Promise.all(resolved.map(async (backend) => {
    if (backend.id !== target || backend.provider !== "ibm" || !backend.available) return backend;
    const credential = backend.credentialSource === "own"
      ? await ownIbmCredential(principal.organizationId)
      : platformIbmCredential();
    return credential ? withIbmTopology(backend, credential) : backend;
  }));
}

async function ownIbmCredential(organizationId: string) {
  const key = await readOwnKey(organizationId, "ibm");
  return key?.config.crn ? { apiKey: key.apiKey, crn: key.config.crn } : null;
}

/**
 * The credential for one job, decided by what was quoted (`backend` is the copy
 * stored in the route decision). Returns undefined for the built-in simulator
 * and throws when the workspace may no longer use the machine.
 */
export async function accessFor(organizationId: string, backend: Pick<Backend, "id" | "provider" | "credentialSource">, options: { alreadySubmitted?: boolean } = {}): Promise<ProviderAccess | undefined> {
  if (isBuiltIn(backend.id)) return undefined;
  if (backend.credentialSource === "own") {
    const provider = keyProviderFor(backend);
    const key = provider ? await readOwnKey(organizationId, provider) : null;
    if (provider === "ionq" && key) return { source: "own", provider, apiKey: key.apiKey };
    if (provider === "ibm" && key?.config.crn) return { source: "own", provider, apiKey: key.apiKey, crn: key.config.crn };
    throw new RepositorySourceError(`This run needs your ${provider === "ibm" ? "IBM" : "IonQ"} key, which has been removed.`, 409, "provider_key_missing");
  }
  // A job the provider already holds is still followed to its end after access
  // is switched off; only new submissions need the entitlement.
  if (options.alreadySubmitted || await platformHardwareAllowed(organizationId)) return { source: "platform" };
  throw new RepositorySourceError("Hardware runs on this deployment's accounts are not open to this workspace.", 403, "hardware_locked");
}

/**
 * What the provider expects to bill the workspace for a run on its own key, in
 * US dollars. Only IonQ offers this; null means no estimate exists.
 */
export function ownCostEstimator(organizationId: string) {
  return async (backend: Backend, analysis: CircuitAnalysis, shots: number): Promise<number | null> => {
    const machine = IONQ_MACHINES[backend.id];
    if (!machine) return null;
    const key = await readOwnKey(organizationId, "ionq");
    if (!key) return null;
    return estimateIonqCost(key.apiKey, {
      machine, qubits: analysis.qubits, shots,
      oneQubitGates: analysis.gates - analysis.twoQubitGates, twoQubitGates: analysis.twoQubitGates,
    });
  };
}

/** Checks an IBM key and instance, and lists the machines it can reach. */
export async function inspectIbmInstance(credential: { apiKey: string; crn: string }): Promise<StoredKey["config"]> {
  return { crn: credential.crn, devices: await listIbmDevices(credential) };
}

/** How this caller would reach a listed machine. */
export function accessLabel(backend: Backend): "open" | "own_key" | "platform" | "locked" {
  if (isBuiltIn(backend.id)) return "open";
  if (backend.credentialSource === "own") return "own_key";
  return backend.available ? "platform" : "locked";
}

interface JobForAccess {
  organization_id: string;
  selected_backend_id: string;
  route_decision?: { candidates?: Array<{ backend: Backend }> } | null;
}

/**
 * The access a stored job needs for `backendId`, read from the copy of the
 * machine it was quoted on, so a job never silently changes who pays.
 */
export function accessForJob(job: JobForAccess, backendId: string = job.selected_backend_id, options: { alreadySubmitted?: boolean } = {}) {
  const quoted = job.route_decision?.candidates?.find((candidate) => candidate.backend.id === backendId)?.backend;
  const backend = quoted ?? getBackend(backendId) ?? { id: backendId, provider: backendId.split("-")[0] };
  return accessFor(job.organization_id, backend, options);
}
