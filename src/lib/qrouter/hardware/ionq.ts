// Execution client for IonQ's v0.4 API (https://docs.ionq.com/api-reference/v0.4).
// The key is always passed in: it is the workspace's own or this deployment's,
// and providerAccess decides which.

import { logUpstreamFailure, upstreamHttpError, UpstreamError } from "../../security/upstream";
import type { ProviderStatus } from "../execution";

const BASE = "https://api.ionq.co/v0.4";

/** Catalog id → IonQ backend name. */
export const IONQ_MACHINES: Record<string, string> = {
  "ionq-simulator": "simulator",
  "ionq-forte-1": "qpu.forte-1",
};

async function call(apiKey: string, label: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    // Paths are built here from our own ids; a URL from a response body is never
    // followed with the key attached.
    headers: { accept: "application/json", "content-type": "application/json", authorization: `apiKey ${apiKey}` },
    signal: AbortSignal.timeout(Number(process.env.QROUTER_PROVIDER_TIMEOUT_MS ?? 20_000)),
  });
  if (!response.ok) {
    const failure = await upstreamHttpError(label, response);
    // The generic wording blames this deployment; here it is the key in use.
    if (response.status === 401 || response.status === 403) {
      throw new UpstreamError(`${label} (${response.status}). The key was refused; check it and its permissions.`, response.status);
    }
    throw failure;
  }
  return response.json() as Promise<unknown>;
}

/** Throws if IonQ does not accept the key. */
export async function verifyIonqKey(apiKey: string): Promise<void> {
  await call(apiKey, "IonQ did not accept this API key", "/whoami");
}

export interface IonqJob {
  machine: string;
  name: string;
  shots: number;
  qubits: number;
  circuit: Array<Record<string, unknown>>;
}

export async function submitIonqJob(apiKey: string, job: IonqJob): Promise<string> {
  const data = await call(apiKey, "IonQ rejected the job", "/jobs", {
    method: "POST",
    body: JSON.stringify({
      type: "ionq.circuit.v1",
      backend: job.machine,
      name: job.name,
      shots: job.shots,
      metadata: { qrouter_qubits: String(job.qubits), qrouter_job_id: job.name },
      input: { gateset: "qis", qubits: job.qubits, circuit: job.circuit },
    }),
  }) as { id?: string };
  if (!data.id) throw new UpstreamError("IonQ did not return a job ID.");
  return data.id;
}

/**
 * IonQ keys are little-endian integers: qubit i is bit 2^i. Written in binary,
 * qubit 0 is therefore the rightmost character, which is the platform's order.
 */
export function ionqBitstrings(probabilities: Record<string, number>, qubits: number): Record<string, number> {
  return Object.fromEntries(Object.entries(probabilities).map(([key, value]) => {
    if (!/^\d+$/.test(key)) throw new UpstreamError("IonQ returned an unreadable result.");
    return [BigInt(key).toString(2).padStart(qubits, "0"), value];
  }));
}

async function billedUsd(apiKey: string, path: string): Promise<number | undefined> {
  try {
    const data = await call(apiKey, "IonQ cost request failed", `${path}/cost`) as { cost?: { value?: number; unit?: string } };
    return data.cost?.unit === "usd" && Number.isFinite(data.cost.value) ? data.cost.value : undefined;
  } catch (error) {
    // The result matters more than the invoice line; it can be read at IonQ.
    logUpstreamFailure("IonQ cost unavailable", error);
    return undefined;
  }
}

export async function getIonqJob(apiKey: string, providerJobId: string): Promise<ProviderStatus> {
  const path = `/jobs/${encodeURIComponent(providerJobId)}`;
  const job = await call(apiKey, "IonQ status request failed", path) as {
    status?: string;
    failure?: unknown;
    shots?: number;
    metadata?: { qrouter_qubits?: string };
  };
  const status = String(job.status ?? "submitted").toLowerCase();
  if (status === "completed") {
    const raw = await call(apiKey, "IonQ result request failed", `${path}/results/probabilities`) as Record<string, number>;
    const widest = Math.max(1, ...Object.keys(raw).map((key) => (/^\d+$/.test(key) ? BigInt(key).toString(2).length : 1)));
    const qubits = Number(job.metadata?.qrouter_qubits) || widest;
    return {
      status: "completed",
      actualProviderCost: await billedUsd(apiKey, path),
      result: {
        probabilities: ionqBitstrings(raw, qubits),
        shots: job.shots ?? 0,
        metadata: { result_coordinates: "physical_qubits", bit_order: "q0_right", key_encoding: "binary" },
      },
    };
  }
  if (status === "failed") {
    logUpstreamFailure("IonQ reported a failed job", JSON.stringify(job.failure ?? {}));
    return { status: "failed", error: "IonQ reported that the job failed." };
  }
  if (status === "canceled" || status === "cancelled") return { status: "cancelled" };
  return { status: status === "started" || status === "running" ? "processing" : "submitted" };
}

export async function cancelIonqJob(apiKey: string, providerJobId: string): Promise<void> {
  await call(apiKey, "IonQ cancellation failed", `/jobs/${encodeURIComponent(providerJobId)}/status/cancel`, { method: "PUT" });
}

/** IonQ's own price estimate in US dollars, or null when it cannot give one. */
export async function estimateIonqCost(apiKey: string, input: {
  machine: string; qubits: number; shots: number; oneQubitGates: number; twoQubitGates: number;
}): Promise<number | null> {
  if (input.machine === "simulator") return 0;
  const query = new URLSearchParams({
    backend: input.machine,
    qubits: String(input.qubits),
    shots: String(input.shots),
    "1q_gates": String(Math.max(0, input.oneQubitGates)),
    "2q_gates": String(Math.max(0, input.twoQubitGates)),
  });
  try {
    const data = await call(apiKey, "IonQ estimate failed", `/jobs/estimate?${query}`) as { estimated_total_cost?: number; estimated_unit?: string };
    const usd = !data.estimated_unit || data.estimated_unit === "usd";
    return usd && Number.isFinite(data.estimated_total_cost) ? data.estimated_total_cost as number : null;
  } catch (error) {
    logUpstreamFailure("IonQ estimate unavailable", error);
    return null;
  }
}
