import type { QpuComponent } from "@/lib/qci/types";
import type { Backend } from "./types";
import { configuredNativePricing } from "./pricing";

const same = (gates: string[]) => gates;

/** QRouter's own simulator: no provider account, no key, open to every workspace. */
export const isBuiltIn = (backendId: string) => backendId === "qci-aer-gpu";

/**
 * This deployment's provider accounts are off unless the operator switches them
 * on. Workspaces can still run on their own IonQ and IBM keys.
 */
export const platformHardwareOn = () => process.env.QROUTER_PLATFORM_HARDWARE === "on";

export function lockMessage(backend: Pick<Backend, "provider">) {
  return backend.provider === "ionq" || backend.provider === "ibm"
    ? `add your own ${backend.provider === "ibm" ? "IBM" : "IonQ"} key to run on this machine`
    : "hardware on this provider is not open yet";
}

const IONQ_BASIS = ["x", "y", "z", "h", "s", "sdg", "t", "tdg", "sx", "sxdg", "rx", "ry", "rz", "cx", "swap", "measure"];

const CATALOG: Backend[] = [
  {
    // The id is a stable API/storage key and stays as-is; the display name
    // reflects the hardware actually behind it today.
    id: "qci-aer-gpu", provider: "qci", displayName: "QCI Aer CPU", kind: "simulator",
    status: "online", qubits: 30, nativeGates: same(["id", "x", "y", "z", "h", "s", "sdg", "t", "tdg", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    basisGates: same(["id", "x", "y", "z", "h", "s", "sdg", "t", "tdg", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    connectivity: "all-to-all",
    queueSeconds: 2, fidelity: 1, reliability: 0.999, pricePerShot: 0.000001,
    pricePerTask: 0.002, description: "State-vector simulator",
    available: true,
  },
  {
    id: "aws-sv1", provider: "aws-braket", displayName: "Amazon SV1", kind: "simulator",
    backendName: "sv1",
    status: "online", qubits: 34, nativeGates: same(["x", "y", "z", "h", "s", "t", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    basisGates: same(["x", "y", "z", "h", "s", "t", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    connectivity: "all-to-all",
    queueSeconds: 8, fidelity: 1, reliability: 0.995, pricePerShot: 0.000075,
    pricePerTask: 0, description: "Managed state-vector simulator", region: "us-east-1",
    available: Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.BRAKET_OUTPUT_BUCKET),
  },
  {
    id: "ibm-fez", provider: "ibm", displayName: "IBM Fez", kind: "qpu",
    backendName: "ibm_fez",
    status: "online", qubits: 156, nativeGates: same(["id", "rz", "sx", "x", "cz", "measure"]),
    basisGates: same(["id", "rz", "sx", "x", "cz", "measure"]),
    connectivity: "target",
    queueSeconds: 780, fidelity: 0.992, reliability: 0.975, pricePerShot: 0.00035,
    pricePerTask: 0.3, description: "156-qubit Heron processor", region: "IBM Cloud",
    available: Boolean(process.env.IBM_QUANTUM_TOKEN && process.env.IBM_QUANTUM_INSTANCE),
  },
  {
    id: "ionq-simulator", provider: "ionq", displayName: "IonQ Simulator", kind: "simulator",
    backendName: "simulator",
    status: "online", qubits: 29, nativeGates: same(["gpi", "gpi2", "ms", "measure"]),
    basisGates: same(IONQ_BASIS),
    connectivity: "all-to-all",
    queueSeconds: 30, fidelity: 1, reliability: 0.99, pricePerShot: 0,
    pricePerTask: 0, description: "IonQ's cloud simulator",
    available: Boolean(process.env.IONQ_API_KEY),
  },
  {
    id: "ionq-forte-1", provider: "ionq", displayName: "IonQ Forte 1", kind: "qpu",
    backendName: "qpu.forte-1",
    status: "online", qubits: 36, nativeGates: same(["gpi", "gpi2", "zz", "measure"]),
    // Qiskit-standard names so the compiler worker can build a Target; the IonQ
    // program builder maps them to QIS names (sdg -> si, cx -> cnot, ...).
    basisGates: same(IONQ_BASIS),
    connectivity: "all-to-all",
    queueSeconds: 1200, fidelity: 0.996, reliability: 0.96, pricePerShot: 0.00022,
    pricePerTask: 0.3, description: "36-qubit trapped-ion QPU",
    available: Boolean(process.env.IONQ_API_KEY),
  },
  {
    id: "rigetti-ankaa-3", provider: "aws-braket", displayName: "Rigetti Ankaa-3", kind: "qpu",
    backendName: "ankaa-3",
    status: "online", qubits: 84, nativeGates: same(["rx", "rz", "iswap", "cz", "measure"]),
    basisGates: same(["rx", "rz", "cz", "measure"]),
    connectivity: "target",
    queueSeconds: 540, fidelity: 0.99, reliability: 0.955, pricePerShot: 0.0009,
    pricePerTask: 0.3, description: "84-qubit superconducting QPU", region: "us-west-1",
    available: Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.BRAKET_OUTPUT_BUCKET),
  },
  {
    id: "iqm-garnet", provider: "aws-braket", displayName: "IQM Garnet", kind: "qpu",
    backendName: "garnet",
    status: "online", qubits: 20, nativeGates: same(["prx", "cz", "measure"]),
    basisGates: same(["rx", "ry", "rz", "cz", "measure"]),
    connectivity: "target",
    queueSeconds: 480, fidelity: 0.994, reliability: 0.965, pricePerShot: 0.00145,
    pricePerTask: 0.3, description: "Superconducting resonator architecture", region: "eu-north-1",
    available: Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.BRAKET_OUTPUT_BUCKET),
  },
  {
    id: "xanadu-borealis", provider: "xanadu", displayName: "Xanadu Borealis", kind: "qpu",
    status: "online", qubits: 216, nativeGates: same(["squeezing", "displacement", "beamsplitter", "measure"]),
    // Logical gate-model set the dual-rail encoder (and Qiskit) understand.
    // Hardware native operations stay on nativeGates for the catalog UI.
    basisGates: same(["x", "y", "z", "h", "s", "sdg", "t", "tdg", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    connectivity: "all-to-all",
    queueSeconds: 1800, fidelity: 0.94, reliability: 0.91, pricePerShot: 0.002,
    pricePerTask: 1, description: "Photonic quantum processor",
    available: Boolean(process.env.XANADU_EXECUTION_URL && process.env.XANADU_API_KEY),
  },
  {
    id: "quandela-mosaiq", provider: "quandela", displayName: "Quandela MosaiQ", kind: "qpu",
    status: "online", qubits: 12, nativeGates: same(["phase", "beamsplitter", "measure"]),
    basisGates: same(["x", "y", "z", "h", "s", "sdg", "t", "tdg", "rx", "ry", "rz", "cx", "cz", "swap", "measure"]),
    connectivity: "all-to-all",
    queueSeconds: 960, fidelity: 0.96, reliability: 0.93, pricePerShot: 0.0015,
    pricePerTask: 0.5, description: "Photonic cloud QPU",
    available: Boolean(process.env.QUANDELA_EXECUTION_URL && process.env.QUANDELA_API_KEY),
  },
  {
    id: "qi-starmon-5", provider: "quantum-inspire", displayName: "Starmon-5", kind: "qpu",
    backendName: "starmon-5",
    status: "online", qubits: 5, nativeGates: same(["x", "y", "z", "h", "rx", "ry", "rz", "cz", "measure"]),
    basisGates: same(["x", "y", "z", "h", "rx", "ry", "rz", "cz", "measure"]),
    // Plus-shaped chip: Q2 is the hub connected to Q0, Q1, Q3, Q4.
    connectivity: "custom",
    couplingMap: [[0, 2], [2, 0], [1, 2], [2, 1], [2, 3], [3, 2], [2, 4], [4, 2]],
    queueSeconds: 300, fidelity: 0.97, reliability: 0.94, pricePerShot: 0.0005,
    pricePerTask: 0.1, description: "Five-qubit superconducting QPU",
    available: Boolean(process.env.QI_API_KEY),
  },
];

/** QCI research observations never affect execution identity, quality, or prices. */
export function configuredBackends(): Backend[] {
  return CATALOG.map((backend) => ({
    ...backend,
    available: backend.available && (isBuiltIn(backend.id) || platformHardwareOn()),
    nativePricing: configuredNativePricing(backend),
  }));
}

export const BACKENDS: Backend[] = configuredBackends();
const BACKENDS_BY_ID = new Map(BACKENDS.map((backend) => [backend.id, backend]));

export function getBackend(id: string): Backend | undefined {
  return BACKENDS_BY_ID.get(id);
}

/** @deprecated Research index observations are intentionally ignored by dispatch. */
export function withQciSnapshot(_components: QpuComponent[] = []): Backend[] {
  return BACKENDS;
}

/** JSON catalog contract omits the typed-in rate, queue and quality estimates. */
export function publicBackend(backend: Backend) {
  const { pricePerShot: _shot, pricePerTask: _task, pricePerNqh: _nqh, queueSeconds: _queue, fidelity: _fidelity, reliability: _reliability, ...publicFields } = backend;
  return { ...publicFields, nativePricing: backend.nativePricing ?? { kind: "unknown", reason: "Native pricing has not been configured." } };
}
