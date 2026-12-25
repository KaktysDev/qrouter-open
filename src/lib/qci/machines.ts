// The comparison figures for each machine in the index: qubits, two-qubit gate
// accuracy, and how long the queue is right now.
//
// Server only. It reads with the operator's provider credentials and hands out
// nothing but the fields in `Machine`: no key, account detail or upstream error
// leaves this module. A figure nobody reported is null, never filled in.

import { GetDeviceCommand, SearchDevicesCommand } from "@aws-sdk/client-braket";
import { decryptSecret } from "@/lib/crypto";
import { BRAKET_QPU_REGIONS, braketClient, parseBraketCreds } from "@/lib/providers/braket";
import { getIbmIamToken, medianTwoQubitError, parseIbmCreds } from "@/lib/providers/ibm";
import { IBM_API_VERSION, ibmApiBase } from "@/lib/qrouter/hardware/ibm";
import { logRedactedError } from "@/lib/security/log";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export interface MachineQueue {
  /** Typical wait, where the maker publishes one. */
  seconds?: number;
  /** Otherwise the number of jobs waiting. */
  jobs?: number;
  /** The maker said "more than" this many. */
  atLeast?: true;
}

/** "paused" still takes jobs but is not running them at the moment. */
export type MachineState = "online" | "paused" | "offline";

export interface Machine {
  provider: string;
  device: string;
  qubits: number | null;
  /** Two-qubit gate accuracy from 0 to 1. */
  accuracy: number | null;
  state: MachineState | null;
  queue: MachineQueue | null;
}

export interface Machines {
  updatedAt: string;
  machines: Machine[];
}

export interface LiveStatus {
  state: MachineState | null;
  queue: MachineQueue | null;
  qubits: number | null;
  accuracy?: number | null;
}

/** "ibm_fez", "Forte Enterprise 1" and "qpu.forte-enterprise-1" all compare cleanly. */
export function machineKey(provider: string, device: string): string {
  const plain = (s: string) => s.toLowerCase().replace(/^qpu\./, "").replace(/[^a-z0-9]/g, "");
  return `${plain(provider)}|${plain(device)}`;
}

const TIMEOUT_MS = 8_000;
/** Calibration drifts daily, so an accuracy older than this is not shown. */
const ACCURACY_DAYS = 7;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`status request failed (${res.status})`);
  return res.json();
}

/** IonQ publishes this list openly, with the average queue time in milliseconds. */
export function readIonq(body: unknown): Map<string, LiveStatus> {
  const list = Array.isArray(body) ? body : ((body as { backends?: unknown[] })?.backends ?? []);
  const found = new Map<string, LiveStatus>();
  for (const raw of list as Array<Record<string, unknown>>) {
    const name = String(raw.backend ?? "");
    if (!name.startsWith("qpu.") || raw.status === "retired") continue;
    const state = raw.status === "available" ? "online" : raw.status === "unavailable" ? "offline" : null;
    const wait = positive(raw.average_queue_time);
    found.set(machineKey("IonQ", name), { state, queue: wait ? { seconds: wait / 1000 } : null, qubits: positive(raw.qubits) });
  }
  return found;
}

/** IBM gives a wait estimate when it has one, and always the number of jobs. */
export function readIbm(body: unknown): Map<string, LiveStatus> {
  const found = new Map<string, LiveStatus>();
  const devices = (body as { devices?: Array<Record<string, unknown>> })?.devices ?? [];
  for (const raw of devices) {
    const name = (raw.status as { name?: string } | undefined)?.name;
    const wait = raw.wait_time_seconds as { p50?: unknown; average?: unknown } | null | undefined;
    const seconds = count(wait?.p50) ?? count(wait?.average);
    const jobs = count(raw.queue_length);
    // A stale reading is reported as an error of 1, which the helper rejects.
    const error = medianTwoQubitError(raw);
    found.set(machineKey("IBM", String(raw.name ?? "")), {
      state: name === "online" || name === "paused" || name === "offline" ? name : null,
      queue: seconds !== null ? { seconds } : jobs !== null ? { jobs } : null,
      qubits: positive(raw.qubits),
      accuracy: error === undefined ? null : 1 - error,
    });
  }
  return found;
}

const fidelity = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface BraketCalibration {
  paradigm?: { qubitCount?: unknown };
  service?: { updatedAt?: string };
  standardized?: {
    updatedAt?: string;
    twoQubitProperties?: Record<string, { twoQubitGateFidelity?: Array<{ gateName?: string; fidelity?: unknown }> }>;
    twoQubitGateFidelity?: Array<{ fidelity?: unknown }>;
  };
  provider?: { properties?: { updated_at?: string; mean_two_qubit_gate_fidelity?: { value?: unknown } } };
}

/**
 * Two-qubit gate accuracy from a device's AWS calibration data: the middle qubit
 * pair, not the best one, so that it compares with IBM's median.
 */
export function braketAccuracy(doc: BraketCalibration, since: string): number | null {
  // A calibration with no date, or an old one, is not shown as current.
  const dated = doc.standardized?.updatedAt ?? doc.provider?.properties?.updated_at ?? doc.service?.updatedAt;
  if (!dated || dated.slice(0, 10) < since) return null;
  // Listed per qubit pair (IQM). CZ is the native gate; other entries measure something else.
  const perPair = Object.values(doc.standardized?.twoQubitProperties ?? {}).flatMap((pair) =>
    (pair.twoQubitGateFidelity ?? [])
      .filter((g) => g.gateName?.toLowerCase() === "cz")
      .map((g) => g.fidelity)
      .filter(fidelity),
  );
  if (perPair.length) return median(perPair);
  // Listed once for the whole device (trapped ions).
  const whole = (doc.standardized?.twoQubitGateFidelity ?? []).map((g) => g.fidelity).filter(fidelity);
  if (whole.length) return median(whole);
  // AQT also publishes its own average, as a percentage.
  const mean = doc.provider?.properties?.mean_two_qubit_gate_fidelity?.value;
  return typeof mean === "number" && mean > 50 && mean < 100 ? mean / 100 : null;
}

/** AWS counts waiting tasks, split by priority; it publishes no wait time. */
export function readBraketDevice(device: { deviceStatus?: string; deviceQueueInfo?: Array<{ queue?: string; queueSize?: string }>; deviceCapabilities?: string }): LiveStatus {
  let jobs: number | null = null;
  let atLeast = false;
  for (const entry of device.deviceQueueInfo ?? []) {
    if (entry.queue !== "QUANTUM_TASKS_QUEUE") continue;
    // The size is text: "12", ">4000", sometimes with a note after the number.
    const size = /^\s*(>?)\s*(\d+)/.exec(String(entry.queueSize ?? ""));
    if (!size) continue;
    jobs = (jobs ?? 0) + Number(size[2]);
    atLeast ||= size[1] === ">";
  }
  let calibration: BraketCalibration = {};
  try {
    calibration = (JSON.parse(device.deviceCapabilities ?? "{}") ?? {}) as BraketCalibration;
  } catch {
    /* unreadable capabilities: leave the figures unknown */
  }
  const qubits = positive(calibration.paradigm?.qubitCount);
  const status = device.deviceStatus;
  const state = status === "ONLINE" ? "online" : status === "PAUSED" ? "paused" : status ? "offline" : null;
  return { state, queue: jobs !== null ? { jobs, ...(atLeast ? { atLeast: true as const } : {}) } : null, qubits, accuracy: braketAccuracy(calibration, daysAgo(ACCURACY_DAYS)) };
}

async function braketStatus(secret: string, wanted: Set<string>): Promise<Map<string, LiveStatus>> {
  const creds = parseBraketCreds(secret);
  const found = new Map<string, LiveStatus>();
  if (!creds) return found;
  // One region or device failing must not lose the rest, but it should be on the record.
  const report = (results: PromiseSettledResult<unknown>[]) => {
    for (const r of results) if (r.status === "rejected") logRedactedError("[qci] AWS Braket status partly unavailable", r.reason);
  };
  report(await Promise.allSettled(
    BRAKET_QPU_REGIONS.map(async (region) => {
      const client = braketClient(creds, region);
      const options = { abortSignal: AbortSignal.timeout(TIMEOUT_MS) };
      const search = await client.send(new SearchDevicesCommand({ filters: [] }), options);
      report(await Promise.allSettled(
        (search.devices ?? []).map(async (d) => {
          const key = machineKey(d.providerName ?? "", d.deviceName ?? "");
          if (!d.deviceArn || !wanted.has(key)) return;
          const status = readBraketDevice(await client.send(new GetDeviceCommand({ deviceArn: d.deviceArn }), options));
          // A retired twin in another region must not hide the live one.
          if (!found.has(key) || status.state === "online") found.set(key, status);
        }),
      ));
    }),
  ));
  return found;
}

async function ibmStatus(secret: string): Promise<Map<string, LiveStatus>> {
  // Not JSON.parse directly: its error message quotes the text it failed on.
  const creds = parseIbmCreds(secret);
  if (!creds) return new Map();
  const token = await getIbmIamToken(creds.apiKey, AbortSignal.timeout(TIMEOUT_MS));
  return readIbm(
    await getJson(`${ibmApiBase(creds.crn)}/backends?fields=wait_time_seconds`, {
      Authorization: `Bearer ${token}`,
      "Service-CRN": creds.crn,
      "IBM-API-Version": IBM_API_VERSION,
    }),
  );
}

interface Listed {
  provider: string;
  device: string;
}

interface ObservationRow {
  index_date: string;
  error_source: string | null;
  provider: string;
  device: string;
  qubits: number | string | null;
  two_qubit_error: number | string | null;
  qubits_tier: string | null;
  error_tier: string | null;
}

/** Tiers that mean a maker or an official list actually said so. */
const REPORTED = new Set(["primary", "official", "published"]);

/**
 * The newest reported qubit count and gate accuracy for each machine. Rows come
 * newest first; `accuracySince` is the oldest date an accuracy may carry.
 */
export function reportedSpecs(rows: ObservationRow[], accuracySince: string): Map<string, { qubits: number | null; accuracy: number | null }> {
  const specs = new Map<string, { qubits: number | null; accuracy: number | null }>();
  for (const row of rows) {
    const key = machineKey(row.provider, row.device);
    const spec = specs.get(key) ?? { qubits: null, accuracy: null };
    const qubits = Number(row.qubits);
    const error = Number(row.two_qubit_error);
    if (spec.qubits === null && REPORTED.has(row.qubits_tier ?? "") && qubits > 0) spec.qubits = qubits;
    // The IQM adapter records the best qubit pair, which does not compare with a median.
    const comparable = !(row.error_source ?? "").startsWith("provider.iqm.");
    if (spec.accuracy === null && comparable && row.index_date >= accuracySince && REPORTED.has(row.error_tier ?? "") && error > 0 && error < 1) {
      spec.accuracy = 1 - error;
    }
    specs.set(key, spec);
  }
  return specs;
}

export function assemble(
  listed: Listed[],
  specs: ReturnType<typeof reportedSpecs>,
  sources: Array<Map<string, LiveStatus>>,
): Machine[] {
  return listed.map(({ provider, device }) => {
    const key = machineKey(provider, device);
    const seen = sources.map((s) => s.get(key)).filter((s): s is LiveStatus => Boolean(s));
    // Sources are in order of preference; one that says the machine is up beats one that says it is not.
    const status = seen.find((s) => s.state === "online") ?? seen.find((s) => s.state === "paused") ?? seen[0];
    const spec = specs.get(key);
    return {
      provider,
      device,
      qubits: status?.qubits ?? spec?.qubits ?? null,
      accuracy: spec?.accuracy ?? seen.find((s) => s.accuracy)?.accuracy ?? null,
      state: status?.state ?? null,
      queue: status?.state === "offline" ? null : (status?.queue ?? null),
    };
  });
}

async function quietly(label: string, read: () => Promise<Map<string, LiveStatus>>): Promise<Map<string, LiveStatus>> {
  try {
    return await read();
  } catch (error) {
    logRedactedError(`[qci] ${label} status unavailable`, error);
    return new Map();
  }
}

async function load(): Promise<Machines> {
  const updatedAt = new Date().toISOString();
  if (!isSupabaseConfigured()) return { updatedAt, machines: [] };
  const admin = createAdminClient();

  const [point, observations, keys] = await Promise.all([
    admin.from("qci_index_points").select("point").order("index_date", { ascending: false }).limit(1),
    admin
      .from("qci_observations")
      .select("index_date, provider, device, qubits, two_qubit_error, qubits_tier:raw->qubits->>tier, error_tier:raw->twoQubitError->>tier, error_source:raw->twoQubitError->>source")
      .gte("index_date", daysAgo(60))
      .order("index_date", { ascending: false })
      .limit(1000),
    admin.from("provider_keys").select("provider, encrypted_key").eq("enabled", true),
  ]);
  if (point.error) throw new Error(point.error.message);
  if (observations.error) logRedactedError("[qci] machine specs unavailable", observations.error);
  if (keys.error) logRedactedError("[qci] provider keys unavailable", keys.error);

  const listed = ((point.data?.[0] as { point?: { devices?: Listed[] } } | undefined)?.point?.devices ?? []).map((d) => ({ provider: d.provider, device: d.device }));
  const wanted = new Set(listed.map((d) => machineKey(d.provider, d.device)));

  const secret = (provider: string): string | null => {
    const row = (keys.data ?? []).find((k) => k.provider === provider);
    if (!row) return null;
    try {
      return decryptSecret(row.encrypted_key);
    } catch (error) {
      logRedactedError(`[qci] stored ${provider} key could not be read`, error);
      return null;
    }
  };
  const braketSecret = secret("braket");
  const ibmSecret = secret("ibm");

  const [ionq, ibm, braket] = await Promise.all([
    quietly("IonQ", async () => readIonq(await getJson("https://api.ionq.co/v0.4/backends"))),
    ibmSecret ? quietly("IBM", () => ibmStatus(ibmSecret)) : Promise.resolve(new Map<string, LiveStatus>()),
    braketSecret ? quietly("AWS Braket", () => braketStatus(braketSecret, wanted)) : Promise.resolve(new Map<string, LiveStatus>()),
  ]);

  return { updatedAt, machines: assemble(listed, reportedSpecs((observations.data ?? []) as unknown as ObservationRow[], daysAgo(ACCURACY_DAYS)), [ionq, ibm, braket]) };
}

const FRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;
/** After a failure, an earlier answer is reused only while its queues still mean something. */
const REUSE_MS = 15 * 60_000;
let cached: { expiresAt: number; value: Machines } | null = null;
let pending: Promise<Machines> | null = null;

/** At most one round of provider requests per five minutes per server instance. */
export async function getMachines(): Promise<Machines> {
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  pending ??= load()
    .then((value) => {
      const answered = value.machines.some((m) => m.state !== null);
      cached = { value, expiresAt: Date.now() + (answered ? FRESH_MS : RETRY_MS) };
      return value;
    })
    .catch((error) => {
      logRedactedError("[qci] machine figures unavailable", error);
      const recent = cached && Date.now() - Date.parse(cached.value.updatedAt) < REUSE_MS;
      const value = recent && cached ? cached.value : { updatedAt: new Date().toISOString(), machines: [] };
      cached = { value, expiresAt: Date.now() + RETRY_MS };
      return value;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
