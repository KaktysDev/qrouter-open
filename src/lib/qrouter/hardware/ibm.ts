// Execution client for IBM's Quantum Compute Service REST API
// (https://quantum.cloud.ibm.com/docs/api/qiskit-runtime-rest). The credential is
// always passed in: the workspace's own or this deployment's, as providerAccess
// decides. A credential is an IBM Cloud API key plus the instance CRN.

import { createHash } from "crypto";
import { logUpstreamFailure, upstreamHttpError, UpstreamError } from "../../security/upstream";
import type { ProviderStatus } from "../execution";

const IAM_URL = "https://iam.cloud.ibm.com/identity/token";
export const IBM_API_VERSION = "2026-04-15";

export interface IbmCredential { apiKey: string; crn: string }
export interface IbmDevice { name: string; qubits: number; status: string }
export interface IbmTopology { qubits: number; basisGates: string[]; couplingMap: number[][] }

/**
 * IBM serves European instances from their own host. The region is read from the
 * CRN, but only ever picks between these two fixed addresses.
 */
export function ibmApiBase(crn: string): string {
  return crn.split(":")[5] === "eu-de" ? "https://eu-de.quantum.cloud.ibm.com/api/v1" : "https://quantum.cloud.ibm.com/api/v1";
}

const timeout = () => AbortSignal.timeout(Number(process.env.QROUTER_PROVIDER_TIMEOUT_MS ?? 20_000));

// IAM tokens live an hour. Keyed by a hash so the key itself is not a map key.
const tokens = new Map<string, { token: string; expiresAt: number }>();

export function resetIbmTokenCache() {
  tokens.clear();
}

async function bearer(apiKey: string): Promise<string> {
  const id = createHash("sha256").update(apiKey).digest("hex");
  const cached = tokens.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const response = await fetch(IAM_URL, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ibm:params:oauth:grant-type:apikey", apikey: apiKey }),
    signal: timeout(),
  });
  if (!response.ok) throw await upstreamHttpError("IBM did not accept this API key", response);
  const data = await response.json() as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new UpstreamError("IBM did not return an access token.");
  if (tokens.size >= 500) tokens.clear();
  tokens.set(id, { token: data.access_token, expiresAt: Date.now() + Math.max(60, (data.expires_in ?? 3600) - 120) * 1000 });
  return data.access_token;
}

async function call(credential: IbmCredential, label: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${ibmApiBase(credential.crn)}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${await bearer(credential.apiKey)}`,
      "Service-CRN": credential.crn,
      "IBM-API-Version": IBM_API_VERSION,
    },
    signal: timeout(),
  });
  if (!response.ok) {
    const failure = await upstreamHttpError(label, response);
    // The generic wording blames this deployment; here it is the key in use.
    if (response.status === 401 || response.status === 403) {
      throw new UpstreamError(`${label} (${response.status}). The key was refused; check it and its permissions.`, response.status);
    }
    throw failure;
  }
  if (response.status === 204) return null;
  return response.json() as Promise<unknown>;
}

const DEVICE_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** The machines this instance can use. Also proves the key and CRN work. */
export async function listIbmDevices(credential: IbmCredential): Promise<IbmDevice[]> {
  const data = await call(credential, "IBM did not accept this instance", "/backends") as {
    devices?: Array<{ name?: string; qubits?: number | null; status?: { name?: string } | string }>;
  };
  return (data.devices ?? [])
    .map((device) => ({
      name: String(device.name ?? ""),
      qubits: Number(device.qubits) || 0,
      status: String(typeof device.status === "string" ? device.status : device.status?.name ?? "online"),
    }))
    .filter((device) => DEVICE_NAME.test(device.name) && device.qubits > 0);
}

/** What the compiler needs to target one machine. */
export async function getIbmTopology(credential: IbmCredential, name: string): Promise<IbmTopology> {
  if (!DEVICE_NAME.test(name)) throw new UpstreamError("Unknown IBM machine name.");
  const data = await call(credential, "IBM did not describe this machine", `/backends/${name}/configuration`) as {
    n_qubits?: number; basis_gates?: string[]; coupling_map?: number[][];
  };
  if (!data.n_qubits || !data.basis_gates?.length || !data.coupling_map?.length) {
    throw new UpstreamError(`IBM did not return a coupling map for ${name}.`);
  }
  return { qubits: data.n_qubits, basisGates: data.basis_gates, couplingMap: data.coupling_map };
}

export async function submitIbmJob(credential: IbmCredential, job: { machine: string; qasm3: string; shots: number }): Promise<string> {
  const data = await call(credential, "IBM rejected the job", "/jobs", {
    method: "POST",
    body: JSON.stringify({
      program_id: "sampler",
      backend: job.machine,
      params: { pubs: [[job.qasm3, null, job.shots]], version: 2 },
    }),
  }) as { id?: string } | null;
  if (!data?.id) throw new UpstreamError("IBM did not return a job ID.");
  return data.id;
}

interface SamplerData { [register: string]: { samples?: string[]; num_bits?: number } }

/**
 * Turns Sampler V2 samples (hex, one per shot, per classical register) into
 * counts. Bit 0 is the rightmost character. With several registers the joint key
 * lists them last-declared first, separated by spaces, as Qiskit prints them.
 */
export function ibmCounts(data: SamplerData, widths: Array<{ name: string; width: number }>) {
  const names = Object.keys(data).filter((name) => Array.isArray(data[name]?.samples));
  if (!names.length) throw new UpstreamError("IBM returned no measurement samples.");
  const declared = widths.map((register) => register.name).filter((name) => names.includes(name));
  const ordered = [...declared, ...names.filter((name) => !declared.includes(name))];
  const bits = (name: string) => {
    const width = data[name].num_bits ?? widths.find((register) => register.name === name)?.width ?? 0;
    return data[name].samples!.map((sample) => {
      if (!/^0x[0-9a-f]+$/i.test(sample)) throw new UpstreamError("IBM returned an unreadable sample.");
      return BigInt(sample).toString(2).padStart(width, "0");
    });
  };
  const perRegister = new Map(ordered.map((name) => [name, bits(name)]));
  const shots = Math.max(...[...perRegister.values()].map((samples) => samples.length));
  const tally = (samples: string[]) => samples.reduce<Record<string, number>>((counts, key) => {
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const joint = Array.from({ length: shots }, (_, shot) => [...ordered].reverse().map((name) => perRegister.get(name)![shot]).join(" "));
  return {
    shots,
    counts: tally(joint),
    registers: Object.fromEntries(ordered.map((name) => [name, tally(perRegister.get(name)!)])),
  };
}

export async function getIbmJob(credential: IbmCredential, providerJobId: string, widths: Array<{ name: string; width: number }> = []): Promise<ProviderStatus> {
  const path = `/jobs/${encodeURIComponent(providerJobId)}`;
  const job = await call(credential, "IBM status request failed", path) as {
    state?: { status?: string; reason?: string }; status?: string;
  };
  const status = String(job.state?.status ?? job.status ?? "Queued").toLowerCase();
  if (status === "completed") {
    const body = await call(credential, "IBM result request failed", `${path}/results`) as { results?: Array<{ data?: SamplerData }> } | null;
    const data = body?.results?.[0]?.data;
    if (!data) return { status: "processing" }; // 204: finished, result not stored yet
    const { counts, registers, shots } = ibmCounts(data, widths);
    return {
      status: "completed",
      result: {
        counts,
        ...(Object.keys(registers).length > 1 ? { registers } : {}),
        shots,
        metadata: { result_coordinates: "classical", bit_order: "q0_right", key_encoding: "binary" },
      },
    };
  }
  if (status === "failed") {
    logUpstreamFailure("IBM reported a failed job", job.state?.reason ?? "");
    return { status: "failed", error: "IBM reported that the job failed." };
  }
  if (status.startsWith("cancelled")) return { status: "cancelled" };
  return { status: status === "running" ? "processing" : "submitted" };
}

export async function cancelIbmJob(credential: IbmCredential, providerJobId: string): Promise<void> {
  await call(credential, "IBM cancellation failed", `/jobs/${encodeURIComponent(providerJobId)}/cancel`, { method: "POST" });
}
