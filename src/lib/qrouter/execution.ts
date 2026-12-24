import { BraketClient, CancelQuantumTaskCommand, CreateQuantumTaskCommand, GetQuantumTaskCommand } from "@aws-sdk/client-braket";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getBackend, isBuiltIn } from "./catalog";
import { cancelIbmJob, getIbmJob, submitIbmJob, type IbmCredential } from "./hardware/ibm";
import { cancelIonqJob, getIonqJob, IONQ_MACHINES, submitIonqJob } from "./hardware/ionq";
import type { ProviderAccess } from "./providerAccess";
import { qasm2ToQasm3, qasm2ToIonqCircuit } from "./encoding/wire";
export { qasm2ToQasm3, qasm2ToIonqCircuit, ionqMeasurementMap } from "./encoding/wire";
import { nativeProgramFor } from "./encoding/native";
import type { ExecutionBundle } from "./encoding/types";
import { simulateCircuit } from "./simulator";
import { analyzeCircuit } from "./analyze";
import type { CircuitAnalysis } from "./types";
import { redactSecrets } from "../security/log";
import { logUpstreamFailure, UpstreamError, upstreamHttpError, upstreamSdkCall } from "../security/upstream";

export interface Submission { providerJobId: string; status: "submitted" | "completed"; result?: Record<string, unknown> }
export interface ProviderStatus { status: "submitted" | "processing" | "completed" | "failed" | "cancelled"; result?: Record<string, unknown>; error?: string; actualProviderCost?: number }

const BRAKET_DEVICES: Record<string, { arn: string; region: string }> = {
  "aws-sv1": { arn: "arn:aws:braket:::device/quantum-simulator/amazon/sv1", region: "us-east-1" },
  "iqm-garnet": { arn: "arn:aws:braket:eu-north-1::device/qpu/iqm/Garnet", region: "eu-north-1" },
  "rigetti-ankaa-3": { arn: "arn:aws:braket:us-west-1::device/qpu/rigetti/Ankaa-3", region: "us-west-1" },
};

const providerTimeout = () => AbortSignal.timeout(Number(process.env.QROUTER_PROVIDER_TIMEOUT_MS ?? 20_000));


type SubmissionBundle = Pick<ExecutionBundle, "media_type" | "payload">;

function requireBundleType(bundle: SubmissionBundle | undefined, mediaType: string) {
  if (bundle && bundle.media_type !== mediaType) throw new Error(`Submission requires ${mediaType}; quoted bundle contains ${bundle.media_type}. Request a new quote.`);
}

async function submitVultr(analysis: CircuitAnalysis, shots: number, idempotencyKey: string, bundle?: SubmissionBundle): Promise<Submission> {
  requireBundleType(bundle, "text/qasm2");
  const executionAnalysis = bundle ? { ...analysis, normalizedQasm2: bundle.payload } : analysis;
  const endpoint = process.env.VULTR_SIMULATOR_URL;
  if (!endpoint) {
    return { providerJobId: `local_${crypto.randomUUID()}`, status: "completed", result: simulateCircuit(executionAnalysis, shots) as unknown as Record<string, unknown> };
  }
  const response = await fetch(`${endpoint.replace(/\/$/, "")}/v1/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.VULTR_SIMULATOR_TOKEN ?? ""}`, "idempotency-key": idempotencyKey },
    body: JSON.stringify({ qasm: executionAnalysis.normalizedQasm2, shots }),
    signal: providerTimeout(),
  });
  if (!response.ok) throw new Error(`The simulator rejected the job (${response.status}).`);
  const data = await response.json() as { id: string; result?: Record<string, unknown> };
  return { providerJobId: data.id, status: data.result ? "completed" : "submitted", result: data.result };
}

async function submitBraket(backendId: string, analysis: CircuitAnalysis, shots: number, clientToken: string, bundle?: SubmissionBundle): Promise<Submission> {
  const device = BRAKET_DEVICES[backendId];
  const bucket = process.env.BRAKET_OUTPUT_BUCKET;
  if (!device || !bucket) throw new Error("Amazon Braket is not configured.");
  const client = new BraketClient({ region: device.region });
  requireBundleType(bundle, "application/vnd.amazon.braket.openqasm+json");
  const action = bundle?.payload ?? JSON.stringify({ braketSchemaHeader: { name: "braket.ir.openqasm.program", version: "1" }, source: qasm2ToQasm3(analysis.normalizedQasm2) });
  const response = await upstreamSdkCall("Amazon Braket rejected the job", () => client.send(new CreateQuantumTaskCommand({
    action, clientToken: clientToken.slice(0, 64), deviceArn: device.arn,
    outputS3Bucket: bucket, outputS3KeyPrefix: `qrouter/${clientToken}`, shots,
    tags: { product: "qrouter", job: clientToken },
  })));
  if (!response.quantumTaskArn) throw new Error("Amazon Braket did not return a task ARN.");
  return { providerJobId: response.quantumTaskArn, status: "submitted" };
}

type AccountProvider = "ionq" | "ibm";

function accountProvider(backendId: string): AccountProvider | null {
  return backendId.startsWith("ionq-") ? "ionq" : backendId.startsWith("ibm-") ? "ibm" : null;
}

function ionqKey(access: ProviderAccess): string {
  if (access.source === "own") {
    if (access.provider !== "ionq") throw new Error("This job needs an IonQ key.");
    return access.apiKey;
  }
  const token = process.env.IONQ_API_KEY;
  if (!token) throw new Error("IonQ is not configured.");
  return token;
}

function ibmCredential(access: ProviderAccess): IbmCredential {
  if (access.source === "own") {
    if (access.provider !== "ibm") throw new Error("This job needs an IBM key.");
    return { apiKey: access.apiKey, crn: access.crn };
  }
  const apiKey = process.env.IBM_QUANTUM_TOKEN;
  const crn = process.env.IBM_QUANTUM_INSTANCE;
  if (!apiKey || !crn) throw new Error("IBM Quantum is not configured.");
  return { apiKey, crn };
}

/** "ibm-fez" is IBM's "ibm_fez". */
const ibmMachine = (backendId: string) => getBackend(backendId)?.backendName ?? backendId.replace(/-/g, "_");

async function submitIbm(backendId: string, access: ProviderAccess, analysis: CircuitAnalysis, shots: number, bundle?: SubmissionBundle): Promise<Submission> {
  requireBundleType(bundle, "text/qasm3");
  const qasm3 = bundle?.payload ?? qasm2ToQasm3(analysis.normalizedQasm2, "stdgates");
  const providerJobId = await submitIbmJob(ibmCredential(access), { machine: ibmMachine(backendId), qasm3, shots });
  return { providerJobId, status: "submitted" };
}

async function submitIonq(backendId: string, access: ProviderAccess, analysis: CircuitAnalysis, shots: number, jobId: string, bundle?: SubmissionBundle): Promise<Submission> {
  requireBundleType(bundle, "application/vnd.ionq.circuit+json");
  const machine = IONQ_MACHINES[backendId];
  if (!machine) throw new Error(`Execution adapter for ${backendId} is not enabled.`);
  const program = bundle ? JSON.parse(bundle.payload) as { qubits: number; circuit: Array<Record<string, unknown>> } : null;
  const providerJobId = await submitIonqJob(ionqKey(access), {
    machine, name: jobId, shots,
    qubits: program?.qubits ?? analysis.qubits,
    circuit: program?.circuit ?? qasm2ToIonqCircuit(analysis.normalizedQasm2),
  });
  return { providerJobId, status: "submitted" };
}

const EXECUTION_BRIDGES: Record<string, { name: string; url: () => string | undefined; token: () => string | undefined }> = {
  "xanadu-borealis": { name: "Xanadu", url: () => process.env.XANADU_EXECUTION_URL, token: () => process.env.XANADU_API_KEY },
  "quandela-mosaiq": { name: "Quandela", url: () => process.env.QUANDELA_EXECUTION_URL, token: () => process.env.QUANDELA_API_KEY },
  "qi-starmon-5": { name: "Quantum Inspire", url: () => process.env.QI_EXECUTION_URL, token: () => process.env.QI_API_KEY },
};

function bridgeAuth(backendId: string) {
  const bridge = EXECUTION_BRIDGES[backendId];
  if (!bridge) return null;
  const url = bridge.url()?.replace(/\/$/, "");
  const token = bridge.token();
  if (!url || !token) return null;
  return { name: bridge.name, url, token };
}

async function submitExecutionBridge(backendId: string, analysis: CircuitAnalysis, shots: number, idempotencyKey: string, bundle?: SubmissionBundle): Promise<Submission> {
  const bridge = bridgeAuth(backendId);
  if (!bridge) throw new Error(`${EXECUTION_BRIDGES[backendId]?.name ?? backendId} is not configured.`);
  const backend = { id: backendId, provider: backendId === "qi-starmon-5" ? "quantum-inspire" : backendId === "xanadu-borealis" ? "xanadu" : "quandela", displayName: bridge.name };
  requireBundleType(bundle, backendId === "qi-starmon-5" ? "text/cqasm" : "application/json");
  const encoding = bundle ? (bundle.media_type === "text/cqasm" ? { format: "cqasm-1.0", source: bundle.payload, qubits: analysis.qubits } : JSON.parse(bundle.payload)) : nativeProgramFor(backend, analysis.normalizedQasm2);
  const response = await fetch(`${bridge.url}/v1/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bridge.token}`, "idempotency-key": idempotencyKey },
    body: JSON.stringify({ qasm: analysis.normalizedQasm2, shots, backend_id: backendId, encoding }),
    signal: providerTimeout(),
  });
  if (!response.ok) throw await upstreamHttpError(`${bridge.name} rejected the job`, response);
  const data = await response.json() as { id?: string; providerJobId?: string; result?: Record<string, unknown> };
  const providerJobId = data.id ?? data.providerJobId;
  if (!providerJobId) throw new Error(`${bridge.name} did not return a job ID.`);
  return { providerJobId, status: data.result ? "completed" : "submitted", result: data.result };
}

async function getExecutionBridgeStatus(backendId: string, providerJobId: string): Promise<ProviderStatus> {
  const bridge = bridgeAuth(backendId);
  if (!bridge) throw new Error(`${EXECUTION_BRIDGES[backendId]?.name ?? backendId} is not configured.`);
  const response = await fetch(`${bridge.url}/v1/jobs/${encodeURIComponent(providerJobId)}`, {
    headers: { authorization: `Bearer ${bridge.token}` }, signal: providerTimeout(),
  });
  if (!response.ok) throw new Error(`${bridge.name} status request failed (${response.status}).`);
  const status = await response.json() as ProviderStatus;
  // The reported cost stays: billing and failover depend on it. Only the text is replaced.
  if (status.status === "failed") return { ...providerFailure(bridge.name, status.error), actualProviderCost: status.actualProviderCost };
  if (!status.error) return status;
  logUpstreamFailure(`${bridge.name} reported a problem`, status.error);
  return { ...status, error: `${bridge.name} reported a problem with the job.` };
}

async function cancelExecutionBridge(backendId: string, providerJobId: string) {
  const bridge = bridgeAuth(backendId);
  if (!bridge) throw new Error(`${EXECUTION_BRIDGES[backendId]?.name ?? backendId} is not configured.`);
  const response = await fetch(`${bridge.url}/v1/jobs/${encodeURIComponent(providerJobId)}`, {
    method: "DELETE", headers: { authorization: `Bearer ${bridge.token}` }, signal: providerTimeout(),
  });
  if (!response.ok) throw new Error(`${bridge.name} cancellation failed (${response.status}).`);
}

function qiBase() {
  return (process.env.QI_API_BASE ?? "https://api.quantum-inspire.com").replace(/\/$/, "");
}

function qiHeaders() {
  const token = process.env.QI_API_KEY;
  if (!token) throw new Error("Quantum Inspire is not configured.");
  return { accept: "application/json", "content-type": "application/json", authorization: `Token ${token}` };
}

async function qiFetch(path: string, init: RequestInit = {}) {
  const response = await fetch(`${qiBase()}${path}`, { ...init, headers: { ...qiHeaders(), ...(init.headers ?? {}) }, signal: providerTimeout() });
  if (!response.ok) throw await upstreamHttpError("Quantum Inspire request failed", response);
  if (response.status === 204) return null;
  return response.json() as Promise<unknown>;
}

function qiList<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object" && Array.isArray((payload as { results?: unknown }).results)) {
    return (payload as { results: T[] }).results;
  }
  return [];
}

function qiJobId(value: unknown) {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    const match = /\/(\d+)\/?$/.exec(value);
    return match ? match[1] : value;
  }
  return "";
}

type QiBackendType = { url?: string; name?: string; is_hardware_backend?: boolean };
type QiEntity = { url?: string; id?: number | string };

async function submitQuantumInspire(analysis: CircuitAnalysis, shots: number, jobId: string, bundle?: SubmissionBundle): Promise<Submission> {
  requireBundleType(bundle, "text/cqasm");
  const encoding = bundle ? { format: "cqasm-1.0" as const, source: bundle.payload } : nativeProgramFor({ id: "qi-starmon-5", provider: "quantum-inspire", displayName: "Starmon-5" }, analysis.normalizedQasm2);
  const wanted = (process.env.QI_BACKEND ?? "Starmon-5").toLowerCase();
  const backends = qiList<QiBackendType>(await qiFetch("/backendtypes/"));
  const backend = backends.find((item) => (item.name ?? "").toLowerCase() === wanted)
    ?? backends.find((item) => /starmon/i.test(item.name ?? ""));
  if (!backend?.url) throw new Error(`Quantum Inspire has no backend matching "${process.env.QI_BACKEND ?? "Starmon-5"}".`);
  const project = await qiFetch("/projects/", {
    method: "POST",
    body: JSON.stringify({ name: `qrouter-${jobId}`.slice(0, 80), backend_type: backend.url, default_number_of_shots: shots }),
  }) as QiEntity;
  if (!project.url) throw new Error("Quantum Inspire did not return a project URL.");
  const asset = await qiFetch("/assets/", {
    method: "POST",
    body: JSON.stringify({ name: "circuit", project: project.url, content: encoding.format === "cqasm-1.0" ? encoding.source : analysis.normalizedQasm2 }),
  }) as QiEntity;
  if (!asset.url) throw new Error("Quantum Inspire did not return an asset URL.");
  const job = await qiFetch("/jobs/", {
    method: "POST",
    body: JSON.stringify({ name: jobId, input: asset.url, backend_type: backend.url, number_of_shots: shots }),
  }) as QiEntity & { url?: string };
  const providerJobId = qiJobId(job.id) || qiJobId(job.url);
  if (!providerJobId) throw new Error("Quantum Inspire did not return a job ID.");
  return { providerJobId, status: "submitted" };
}

function qiStatusFrom(raw: string): ProviderStatus["status"] {
  const status = raw.toLowerCase();
  if (["complete", "completed", "success"].includes(status)) return "completed";
  if (["failed", "error", "execution_failed", "cancelled_due_to_failed"].includes(status)) return "failed";
  if (["cancelled", "canceled"].includes(status)) return "cancelled";
  if (["running", "executing", "processing"].includes(status)) return "processing";
  return "submitted";
}

async function getQuantumInspireStatus(providerJobId: string): Promise<ProviderStatus> {
  const job = await qiFetch(`/jobs/${encodeURIComponent(providerJobId)}/`) as {
    status?: string; results?: string; failure_reason?: string; error?: string;
  };
  const status = qiStatusFrom(job.status ?? "submitted");
  if (status === "failed") return providerFailure("Quantum Inspire", job.failure_reason ?? job.error);
  if (status !== "completed") return { status };
  const resultUrl = typeof job.results === "string" ? job.results : `${qiBase()}/jobs/${encodeURIComponent(providerJobId)}/result/`;
  const path = resultUrl.startsWith("http") ? new URL(resultUrl).pathname : resultUrl;
  const result = await qiFetch(path.startsWith("/") ? path : `/${path}`) as {
    histogram?: Record<string, number>;
    histogram_qubit_count?: number;
  };
  return { status: "completed", result: { probabilities: result.histogram ?? {}, metadata: { histogramQubitCount: result.histogram_qubit_count, result_coordinates: "physical_qubits", bit_order: "q0_right", key_encoding: "decimal" } } };
}

async function cancelQuantumInspire(providerJobId: string) {
  await qiFetch(`/jobs/${encodeURIComponent(providerJobId)}/`, { method: "DELETE" });
}

function providerFailure(provider: string, detail: unknown): ProviderStatus {
  if (detail) logUpstreamFailure(`${provider} reported a failed job`, detail);
  return { status: "failed", error: `${provider} reported that the job failed.` };
}

/** JSON parse errors quote the text they choked on, which here is a provider's response. */
async function readableErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    logUpstreamFailure("Unreadable provider response", error);
    throw new UpstreamError("The provider returned an unreadable response.");
  }
}

export interface ExecutionAccess {
  /** Required for every machine except the built-in simulator. */
  access?: ProviderAccess;
  /** Classical registers of the submitted circuit, for reading per-shot samples. */
  registers?: Array<{ name: string; width: number }>;
}

function requireAccess(backendId: string, access: ProviderAccess | undefined): ProviderAccess {
  if (!access) throw new Error(`Hardware access for ${backendId} is locked.`);
  // A workspace's own key only ever goes to the provider it belongs to.
  if (access.source === "own" && accountProvider(backendId) !== access.provider) {
    throw new Error(`The saved ${access.provider} key cannot run ${backendId}.`);
  }
  return access;
}

export function submitToProvider(backendId: string, analysis: CircuitAnalysis, shots: number, jobId: string, bundle?: Pick<ExecutionBundle, "media_type" | "payload">, options?: ExecutionAccess & { localDemo?: boolean }): Promise<Submission> {
  return readableErrors(() => submit(backendId, analysis, shots, jobId, bundle, options));
}

export function getProviderStatus(backendId: string, providerJobId: string, options?: ExecutionAccess): Promise<ProviderStatus> {
  return readableErrors(async () => {
    const status = await readStatus(backendId, providerJobId, options);
    // On the user's own account the provider bills them, so QRouter's cost is zero.
    return options?.access?.source === "own" && status.status === "completed" ? { ...status, actualProviderCost: 0 } : status;
  });
}

async function submit(backendId: string, analysis: CircuitAnalysis, shots: number, jobId: string, bundle?: Pick<ExecutionBundle, "media_type" | "payload">, options?: ExecutionAccess & { localDemo?: boolean }): Promise<Submission> {
  if (options?.localDemo) {
    if (!isBuiltIn(backendId)) throw new Error("Development demo execution cannot submit to an external provider.");
    if (!bundle) throw new Error("Development demo execution requires its quoted circuit bundle.");
    requireBundleType(bundle, "text/qasm2");
    // Even if the host has a remote worker or paid provider credentials, an
    // anonymous demo always completes inline and performs no network request.
    const quotedAnalysis = analyzeCircuit(bundle.payload, "openqasm2");
    return { providerJobId: `demo_${crypto.randomUUID()}`, status: "completed", result: simulateCircuit(quotedAnalysis, shots) as unknown as Record<string, unknown> };
  }
  if (isBuiltIn(backendId)) return submitVultr(analysis, shots, jobId, bundle);
  const access = requireAccess(backendId, options?.access);
  if (accountProvider(backendId) === "ibm") return submitIbm(backendId, access, analysis, shots, bundle);
  if (accountProvider(backendId) === "ionq") return submitIonq(backendId, access, analysis, shots, jobId, bundle);
  if (BRAKET_DEVICES[backendId]) return submitBraket(backendId, analysis, shots, jobId, bundle);
  if (bridgeAuth(backendId)) return submitExecutionBridge(backendId, analysis, shots, jobId, bundle);
  if (backendId === "qi-starmon-5" && process.env.QI_API_KEY) return submitQuantumInspire(analysis, shots, jobId, bundle);
  throw new Error(`Execution adapter for ${backendId} is not enabled.`);
}

async function readStream(body: NonNullable<Awaited<ReturnType<S3Client["send"]>> extends never ? never : unknown>) {
  const stream = body as { transformToString?: () => Promise<string> };
  if (!stream.transformToString) throw new Error("Unable to read Braket result body.");
  return stream.transformToString();
}

async function readStatus(backendId: string, providerJobId: string, options?: ExecutionAccess): Promise<ProviderStatus> {
  if (isBuiltIn(backendId) && process.env.VULTR_SIMULATOR_URL) {
    const response = await fetch(`${process.env.VULTR_SIMULATOR_URL.replace(/\/$/, "")}/v1/jobs/${encodeURIComponent(providerJobId)}`, { headers: { authorization: `Bearer ${process.env.VULTR_SIMULATOR_TOKEN ?? ""}` }, signal: providerTimeout() });
    if (!response.ok) throw new Error(`Simulator status request failed (${response.status}).`);
    // Our own worker: its messages describe the circuit and are worth keeping.
    const status = await response.json() as ProviderStatus;
    return status.error ? { ...status, error: redactSecrets(String(status.error)).slice(0, 500) } : status;
  }
  if (accountProvider(backendId) === "ibm") return getIbmJob(ibmCredential(requireAccess(backendId, options?.access)), providerJobId, options?.registers);
  if (accountProvider(backendId) === "ionq") return getIonqJob(ionqKey(requireAccess(backendId, options?.access)), providerJobId);
  // Fail closed for every other machine too. The simulator without a worker finishes inline.
  if (!isBuiltIn(backendId)) requireAccess(backendId, options?.access);
  if (bridgeAuth(backendId)) return getExecutionBridgeStatus(backendId, providerJobId);
  if (backendId === "qi-starmon-5" && process.env.QI_API_KEY) return getQuantumInspireStatus(providerJobId);
  const device = BRAKET_DEVICES[backendId];
  if (device) {
    const client = new BraketClient({ region: device.region });
    const task = await upstreamSdkCall("Amazon Braket status request failed", () => client.send(new GetQuantumTaskCommand({ quantumTaskArn: providerJobId })));
    const raw = task.status ?? "QUEUED";
    if (raw === "COMPLETED") {
      const bucket = task.outputS3Bucket ?? process.env.BRAKET_OUTPUT_BUCKET!;
      const key = `${task.outputS3Directory}/results.json`.replace(/^\//, "");
      const object = await upstreamSdkCall("Amazon Braket result download failed", () => new S3Client({ region: device.region }).send(new GetObjectCommand({ Bucket: bucket, Key: key })));
      if (!object.Body) throw new Error("Braket result object did not include a readable body.");
      const result = JSON.parse(await readStream(object.Body)) as Record<string, unknown>;
      return { status: "completed", result: { ...result, metadata: { ...(result.metadata && typeof result.metadata === "object" ? result.metadata : {}), result_coordinates: "physical_qubits", bit_order: "q0_left", key_encoding: "binary" } } };
    }
    if (raw === "FAILED") return providerFailure("Amazon Braket", task.failureReason);
    if (raw === "CANCELLED") return { status: "cancelled" };
    return { status: raw === "RUNNING" ? "processing" : "submitted" };
  }
  throw new Error(`Status adapter for ${backendId} is not enabled.`);
}

export async function cancelProviderJob(backendId: string, providerJobId: string, options?: ExecutionAccess) {
  if (isBuiltIn(backendId) && process.env.VULTR_SIMULATOR_URL) {
    const response = await fetch(`${process.env.VULTR_SIMULATOR_URL.replace(/\/$/, "")}/v1/jobs/${encodeURIComponent(providerJobId)}`, { method: "DELETE", headers: { authorization: `Bearer ${process.env.VULTR_SIMULATOR_TOKEN ?? ""}` }, signal: providerTimeout() });
    if (!response.ok) throw new Error(`Simulator cancellation failed (${response.status}).`);
    return;
  }
  if (accountProvider(backendId) === "ibm") return cancelIbmJob(ibmCredential(requireAccess(backendId, options?.access)), providerJobId);
  if (accountProvider(backendId) === "ionq") return cancelIonqJob(ionqKey(requireAccess(backendId, options?.access)), providerJobId);
  if (!isBuiltIn(backendId)) requireAccess(backendId, options?.access);
  if (bridgeAuth(backendId)) {
    await cancelExecutionBridge(backendId, providerJobId);
    return;
  }
  if (backendId === "qi-starmon-5" && process.env.QI_API_KEY) {
    await cancelQuantumInspire(providerJobId);
    return;
  }
  const device = BRAKET_DEVICES[backendId];
  if (device) {
    await upstreamSdkCall("Amazon Braket cancellation failed", () => new BraketClient({ region: device.region }).send(new CancelQuantumTaskCommand({ quantumTaskArn: providerJobId })));
    return;
  }
  throw new Error(`Cancellation adapter for ${backendId} is not enabled.`);
}
