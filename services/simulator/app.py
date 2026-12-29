from __future__ import annotations

import os
import base64
import copy
import hashlib
import io
import json
import logging
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager
from typing import Literal, Optional

import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from qiskit import qasm2, qasm3, qpy, transpile
from qiskit.exceptions import QiskitError
from qiskit_aer import AerSimulator
from qiskit.quantum_info import Operator
from qiskit.transpiler import CouplingMap, Target, generate_preset_pass_manager

from source_guard import check_source


LOG = logging.getLogger("qrouter.worker")


# The values in the example files are public, so they protect nothing.
EXAMPLE_TOKEN = "replace-with-at-least-32-random-bytes"
TOKEN = os.environ.get("SIMULATOR_TOKEN", "")
# More tokens, comma-separated, so that each caller can have its own and be cut
# off without touching the others.
EXTRA_TOKENS = [token.strip() for token in os.environ.get("SIMULATOR_EXTRA_TOKENS", "").split(",") if token.strip()]
MAX_QUBITS = int(os.environ.get("MAX_QUBITS", "30"))
MAX_SHOTS = int(os.environ.get("MAX_SHOTS", "1000000"))
WORKERS = int(os.environ.get("WORKERS", "2"))
MAX_QUEUED_JOBS = int(os.environ.get("MAX_QUEUED_JOBS", "100"))
# State-vector amplitude updates one job may need: 2^qubits x operations, x shots
# when the circuit has to be replayed for every shot.
MAX_SIMULATION_WORK = float(os.environ.get("MAX_SIMULATION_WORK", "2e12"))
# Starts allowed for a job that keeps being interrupted by a process exit.
MAX_JOB_ATTEMPTS = int(os.environ.get("MAX_JOB_ATTEMPTS", "3"))
REQUIRE_GPU = os.environ.get("REQUIRE_GPU", "false").lower() in {"1", "true", "yes"}
EXECUTOR = ThreadPoolExecutor(max_workers=WORKERS)
LOCK = threading.Lock()
JOB_DB_PATH = os.environ.get("JOB_DB_PATH", "/tmp/qrouter-simulator/jobs.sqlite3")
STARTED_AT = time.time()


JOB_STATUS_COLUMNS = "id, status, result, error, created_at"


@contextmanager
def database():
    os.makedirs(os.path.dirname(JOB_DB_PATH) or ".", exist_ok=True)
    connection = sqlite3.connect(JOB_DB_PATH, timeout=30, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


def initialize_database():
    with database() as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        connection.execute("PRAGMA busy_timeout=5000")
        connection.execute("""
            create table if not exists jobs (
                id text primary key,
                idempotency_key text unique,
                status text not null,
                qasm text not null,
                shots integer not null,
                result text,
                error text,
                created_at real not null,
                updated_at real not null,
                attempts integer not null default 0
            )
        """)
        if "attempts" not in {row["name"] for row in connection.execute("pragma table_info(jobs)")}:
            connection.execute("alter table jobs add column attempts integer not null default 0")


def deserialize_job(row):
    if row is None:
        return None
    job = {"id": row["id"], "status": row["status"], "createdAt": row["created_at"]}
    if row["result"]:
        job["result"] = json.loads(row["result"])
    if row["error"]:
        job["error"] = row["error"]
    return job


def get_stored_job(job_id: str):
    with database() as connection:
        return deserialize_job(connection.execute(
            f"select {JOB_STATUS_COLUMNS} from jobs where id=?",
            (job_id,),
        ).fetchone())


def get_idempotent_job(idempotency_key: str):
    with database() as connection:
        return deserialize_job(connection.execute(
            f"select {JOB_STATUS_COLUMNS} from jobs where idempotency_key=?",
            (idempotency_key,),
        ).fetchone())


def insert_stored_job(job_id: str, payload, idempotency_key: Optional[str] = None):
    now = time.time()
    with database() as connection:
        connection.execute(
            "insert into jobs(id,idempotency_key,status,qasm,shots,created_at,updated_at) values(?,?,?,?,?,?,?)",
            (job_id, idempotency_key, "submitted", payload.qasm, payload.shots, now, now),
        )
    return get_stored_job(job_id)


def update_stored_job(job_id: str, *, status: str, result=None, error=None, unless_cancelled=False):
    clause = " and status!='cancelled'" if unless_cancelled else ""
    with database() as connection:
        connection.execute(
            f"update jobs set status=?,result=?,error=?,updated_at=? where id=?{clause}",
            (status, json.dumps(result) if result is not None else None, error, time.time(), job_id),
        )


def job_status_counts():
    with database() as connection:
        rows = connection.execute("select status,count(*) as count from jobs group by status").fetchall()
    return {row["status"]: int(row["count"]) for row in rows}


def active_job_count():
    with database() as connection:
        row = connection.execute(
            "select count(*) as count from jobs where status in ('submitted','processing')"
        ).fetchone()
    return int(row["count"])


initialize_database()


class JobInput(BaseModel):
    qasm: str = Field(min_length=1, max_length=256_000)
    shots: int = Field(default=1024, ge=1, le=MAX_SHOTS)


class TranspileTarget(BaseModel):
    backend_id: str
    provider: str
    backend_name: Optional[str] = None
    num_qubits: int = Field(ge=1, le=10000)
    basis_gates: list[str] = Field(min_length=1)
    coupling_map: Optional[list[list[int]]] = None
    connectivity: Literal["target", "all-to-all", "custom"] = "target"


class TranspileInput(BaseModel):
    qasm: str = Field(min_length=1, max_length=256_000)
    target: TranspileTarget
    optimization_level: int = Field(default=2, ge=0, le=3)
    seed_transpiler: int = 42
    verify_equivalence: bool = True


class IbmJobInput(BaseModel):
    qpy: str = Field(min_length=1, max_length=2_000_000)
    shots: int = Field(default=1024, ge=1, le=MAX_SHOTS)
    backend_name: Optional[str] = None


def authorize(authorization: Optional[str] = Header(default=None)):
    accepted = [token for token in [TOKEN, *EXTRA_TOKENS] if token and token != EXAMPLE_TOKEN]
    given = (authorization or "").encode()
    if not any(secrets.compare_digest(given, f"Bearer {token}".encode()) for token in accepted):
        raise HTTPException(status_code=401, detail="Invalid simulator token")


def backend():
    if "GPU" in AerSimulator().available_devices():
        return AerSimulator(method="statevector", device="GPU"), "GPU"
    if REQUIRE_GPU:
        raise RuntimeError("GPU execution is required, but Qiskit Aer cannot access a GPU")
    return AerSimulator(method="statevector"), "CPU"


# (REQUIRE_GPU, device|None, name|error, error_until|None). Health and /metrics
# used to construct a new AerSimulator on every probe; load balancers hit
# /health far more often than jobs run. Success stays cached. Failures expire
# so a GPU that appears after a cold start is retried.
_BACKEND_INFO = None
BACKEND_INFO_ERROR_TTL_SECONDS = 15


def backend_info():
    global _BACKEND_INFO
    now = time.time()
    if _BACKEND_INFO is not None and _BACKEND_INFO[0] == REQUIRE_GPU:
        device = _BACKEND_INFO[1]
        if device is not None:
            return _BACKEND_INFO[2], device
        error_until = _BACKEND_INFO[3]
        if error_until is None or now < error_until:
            raise RuntimeError(_BACKEND_INFO[2])
    try:
        simulator, device = backend()
        _BACKEND_INFO = (REQUIRE_GPU, device, simulator.name, None)
        return simulator.name, device
    except Exception as error:
        # /health is public, so the reason is only logged; once per retry interval.
        LOG.warning("Simulator device is unavailable: %s", error)
        _BACKEND_INFO = (REQUIRE_GPU, None, str(error), now + BACKEND_INFO_ERROR_TTL_SECONDS)
        raise


def circuit_metrics(circuit):
    operations = {}
    for name, count in circuit.count_ops().items():
        shown = str(name).removeprefix(OWN_GATE_PREFIX)
        operations[shown] = operations.get(shown, 0) + int(count)
    return {
        "qubits": circuit.num_qubits,
        "classicalBits": circuit.num_clbits,
        "depth": circuit.depth() or 0,
        "gates": sum(count for name, count in operations.items() if name not in {"measure", "barrier", "delay"}),
        "twoQubitGates": sum(1 for instruction in circuit.data if len(instruction.qubits) == 2),
        "operations": operations,
    }


def serialize_layout(compiled):
    layout = getattr(compiled, "layout", None)
    if not layout:
        return None
    try:
        return {
            "logicalToPhysical": {
                str(logical): int(physical)
                for logical, physical in enumerate(layout.final_index_layout(filter_ancillas=True))
            },
            # final_index_layout already includes routing; applying it again is wrong.
            "routingPermutation": [],
        }
    except Exception:
        return {"description": str(layout)}


VERIFY_EQUIVALENCE_MAX_QUBITS = 10
DIAGONAL_TOLERANCE = 1e-8


def measurement_equivalent(source_operator, target_operator):
    """True when the two unitaries differ only by a diagonal phase.

    Qiskit's RemoveDiagonalGatesBeforeMeasure pass (optimization level >= 2)
    legitimately drops diagonal gates that sit directly before a measurement.
    That changes the unitary but not any computational-basis outcome, so a raw
    unitary comparison would reject a perfectly valid compilation.
    """
    residual = source_operator.data @ target_operator.data.conj().T
    off_diagonal = np.abs(residual - np.diag(np.diag(residual))).max()
    return bool(off_diagonal <= DIAGONAL_TOLERANCE)


def verify_equivalence(original, compiled):
    try:
        source = original.remove_final_measurements(inplace=False)
        target = compiled.remove_final_measurements(inplace=False)
        if source.num_qubits > VERIFY_EQUIVALENCE_MAX_QUBITS:
            return None, (
                f"Unitary verification is limited to {VERIFY_EQUIVALENCE_MAX_QUBITS} qubits; "
                "compilation succeeded without direct equivalence proof."
            )
        if source.num_qubits != target.num_qubits:
            return None, "Layout introduced physical ancillas; provider target validation succeeded but direct unitary dimensions differ."
        # from_circuit with the default ignore_set_layout=False applies the
        # recorded initial layout and routing permutation, so valid compilations
        # with non-trivial layouts compare equal.
        source_operator = Operator(source)
        target_operator = Operator.from_circuit(target)
        if source_operator.equiv(target_operator):
            return True, None
        measured = any(instruction.operation.name == "measure" for instruction in original.data)
        if measured and measurement_equivalent(source_operator, target_operator):
            return True, (
                "Equivalent up to a diagonal phase removed before measurement; "
                "every computational-basis outcome is identical."
            )
        return False, "Compiled circuit is not unitary-equivalent to the source circuit."
    except Exception as error:
        return None, f"Equivalence verification unavailable: {error}"


# Words OpenQASM 2 already uses. A program cannot name a gate after one.
_RESERVED_WORDS = frozenset("OPENQASM include qreg creg gate opaque measure reset barrier if U CX pi sin cos tan exp ln sqrt".split())
_STRING_OR_NAME = re.compile(r'"[^"\n]*"|(?<![\w.])[A-Za-z_]\w*')
OWN_GATE_PREFIX = "qrouter_own_"


def load_circuit(source: str):
    """Returns the parsed circuit and its operation count after gate expansion."""
    normalized, operations = check_source(source)
    own = set(re.findall(r"\bgate\s+([A-Za-z_]\w*)", normalized)) - _RESERVED_WORDS
    # Exporters write swap, cswap, crx, p, sx and similar without defining them. A program
    # that defines one of these names itself keeps its own definition.
    known = [item for item in qasm2.LEGACY_CUSTOM_INSTRUCTIONS if item.name not in own]
    # Only Qiskit's own bundled include directory is searched, never the filesystem at large.
    include_path = getattr(qasm2, "LEGACY_INCLUDE_PATH", ())

    def parse(text):
        return qasm2.loads(text, include_path=include_path, custom_instructions=known)

    # The program is validated exactly as written.
    circuit = parse(normalized)
    if own:
        # Qiskit goes by a gate's name: given one called swap, ccx or sx, it can compile or simulate
        # its own meaning in place of the program's definition. A private name prevents that.
        circuit = parse(_STRING_OR_NAME.sub(lambda match: OWN_GATE_PREFIX + match[0] if match[0] in own else match[0], normalized))
    return circuit, operations


def check_simulation_work(circuit, expanded_operations: int, shots: int):
    active, measured = set(), set()
    replay = False
    for instruction in circuit.data:
        name = instruction.operation.name
        if name == "barrier":
            continue
        active.update(instruction.qubits)
        if name in {"if_else", "reset"}:
            replay = True
        elif name == "measure":
            measured.update(instruction.qubits)
        elif measured.intersection(instruction.qubits):
            replay = True
    work = (2 ** len(active)) * max(expanded_operations, 1) * (shots if replay else 1)
    if work > MAX_SIMULATION_WORK:
        raise ValueError(
            f"Circuit is too large to simulate: {len(active)} qubits, {expanded_operations} operations"
            f"{f' and {shots} replayed shots' if replay else ''} exceed the worker's compute limit."
        )


_IBM_BACKENDS: dict[str, tuple[object, float, tuple[str, str]]] = {}
IBM_BACKEND_TTL_SECONDS = 300


def _ibm_env_stamp() -> tuple[str, str]:
    return (
        os.environ.get("IBM_QUANTUM_TOKEN", ""),
        os.environ.get("IBM_QUANTUM_INSTANCE") or None,
    )


def ibm_backend(name: str):
    stamp = _ibm_env_stamp()
    cached = _IBM_BACKENDS.get(name)
    now = time.time()
    if cached and cached[2] == stamp and now - cached[1] < IBM_BACKEND_TTL_SECONDS:
        return cached[0]
    token = stamp[0]
    if not token:
        raise ValueError("IBM_QUANTUM_TOKEN is required for live IBM target retrieval")
    try:
        from qiskit_ibm_runtime import QiskitRuntimeService
    except ImportError as error:
        raise ValueError("qiskit-ibm-runtime is not installed in the compiler image") from error
    service = QiskitRuntimeService(
        channel="ibm_quantum_platform",
        token=token,
        instance=stamp[1],
    )
    backend = service.backend(name)
    _IBM_BACKENDS[name] = (backend, now, stamp)
    return backend


def ibm_backend_revision(backend) -> str:
    version = getattr(backend, "backend_version", None)
    if version:
        return str(version)
    try:
        configuration = backend.configuration()
        return str(getattr(configuration, "backend_version", "") or "")
    except Exception:
        return ""


_IBM_SERVICE = None
_IBM_SERVICE_STAMP = None


def ibm_service():
    global _IBM_SERVICE, _IBM_SERVICE_STAMP
    token = os.environ.get("IBM_QUANTUM_TOKEN")
    if not token:
        raise ValueError("IBM_QUANTUM_TOKEN is required")
    instance = os.environ.get("IBM_QUANTUM_INSTANCE") or None
    stamp = (token, instance)
    if _IBM_SERVICE is not None and _IBM_SERVICE_STAMP == stamp:
        return _IBM_SERVICE
    from qiskit_ibm_runtime import QiskitRuntimeService
    _IBM_SERVICE = QiskitRuntimeService(
        channel="ibm_quantum_platform",
        token=token,
        instance=instance,
    )
    _IBM_SERVICE_STAMP = stamp
    return _IBM_SERVICE


_COMPILE_CACHE: OrderedDict[str, tuple[float, dict]] = OrderedDict()
_COMPILE_CACHE_MAX = 32
_COMPILE_CACHE_TTL_SECONDS = 300
_COMPILE_CACHE_LOCK = threading.Lock()
SKIP_QASM3_PROVIDERS = {"qci", "quantum-inspire", "xanadu", "quandela", "ionq"}


def _compile_cache_key(payload: TranspileInput, ibm_revision: str = "") -> str:
    target = payload.target
    material = json.dumps({
        "qasm": hashlib.sha256(payload.qasm.encode("utf-8")).hexdigest(),
        "backend_id": target.backend_id,
        "provider": target.provider,
        "backend_name": target.backend_name,
        "num_qubits": target.num_qubits,
        "basis_gates": target.basis_gates,
        "coupling_map": target.coupling_map,
        "connectivity": target.connectivity,
        "optimization_level": payload.optimization_level,
        "seed_transpiler": payload.seed_transpiler,
        "verify_equivalence": payload.verify_equivalence,
        # IBM live ISA is not in the request target. Key compiles to
        # backend_version from the cached topology object (5 min TTL).
        # A same-stamp ISA change is accepted; Qiskit exposes no cheaper generation id.
        "ibm_revision": ibm_revision,
    }, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def compile_circuit(payload: TranspileInput):
    ibm = None
    ibm_revision = ""
    if payload.target.provider.lower() == "ibm" and payload.target.backend_name:
        try:
            ibm = ibm_backend(payload.target.backend_name)
            ibm_revision = ibm_backend_revision(ibm)
        except Exception as error:
            LOG.exception("Could not load an IBM target")
            raise ValueError("The live IBM backend target could not be loaded.") from error
    cache_key = _compile_cache_key(payload, ibm_revision)
    with _COMPILE_CACHE_LOCK:
        cached = _COMPILE_CACHE.get(cache_key)
        if cached is not None and time.time() - cached[0] < _COMPILE_CACHE_TTL_SECONDS:
            _COMPILE_CACHE.move_to_end(cache_key)
            return copy.deepcopy(cached[1])
        if cached is not None:
            del _COMPILE_CACHE[cache_key]

    original, _ = load_circuit(payload.qasm)
    if original.num_qubits > payload.target.num_qubits:
        raise ValueError(f"Circuit needs {original.num_qubits} qubits; {payload.target.backend_id} has {payload.target.num_qubits}")

    if ibm is not None:
        pass_manager = generate_preset_pass_manager(
            backend=ibm,
            optimization_level=payload.optimization_level,
            seed_transpiler=payload.seed_transpiler,
        )
    else:
        coupling = None
        if payload.target.connectivity == "custom" and payload.target.coupling_map:
            coupling = CouplingMap(payload.target.coupling_map)
        elif payload.target.connectivity == "target":
            raise ValueError(
                f"{payload.target.backend_id} requires a live provider target or coupling map; refusing all-to-all compilation"
            )
        target = Target.from_configuration(
            basis_gates=list(dict.fromkeys([*payload.target.basis_gates, "measure"])),
            num_qubits=payload.target.num_qubits,
            coupling_map=coupling,
        )
        pass_manager = generate_preset_pass_manager(
            target=target,
            optimization_level=payload.optimization_level,
            seed_transpiler=payload.seed_transpiler,
            # With every qubit connected there is nothing to route. Saying so also stops Qiskit
            # deleting swaps and moving qubits instead: callers read results qubit by qubit.
            routing_method="none" if coupling is None else None,
        )

    compiled = pass_manager.run(original)
    equivalent, verification_note = verify_equivalence(original, compiled) if payload.verify_equivalence else (None, "Verification disabled")
    if equivalent is False:
        raise ValueError(verification_note)
    before = circuit_metrics(original)
    after = circuit_metrics(compiled)
    qpy_buffer = io.BytesIO()
    qpy.dump(compiled, qpy_buffer)
    artifact_qasm = None if payload.target.provider.lower() in SKIP_QASM3_PROVIDERS else qasm3.dumps(compiled)
    result = {
        "qasm": qasm2.dumps(compiled),
        "artifactQasm": artifact_qasm,
        "providerProgram": {"format": "qpy", "data": base64.b64encode(qpy_buffer.getvalue()).decode("ascii")},
        # camelCase to match the TypeScript TranspilationResult contract.
        "target": {
            "backendId": payload.target.backend_id,
            "provider": payload.target.provider,
            "backendName": payload.target.backend_name,
            "numQubits": payload.target.num_qubits,
            "basisGates": payload.target.basis_gates,
            "connectivity": payload.target.connectivity,
            "couplingMap": payload.target.coupling_map,
        },
        "optimizationLevel": payload.optimization_level,
        "seedTranspiler": payload.seed_transpiler,
        "before": before,
        "after": after,
        "layout": serialize_layout(compiled),
        "equivalent": equivalent,
        "verificationNote": verification_note,
        "improvement": {
            "depthPercent": round((before["depth"] - after["depth"]) / max(before["depth"], 1) * 100, 2),
            "gatePercent": round((before["gates"] - after["gates"]) / max(before["gates"], 1) * 100, 2),
        },
    }
    with _COMPILE_CACHE_LOCK:
        _COMPILE_CACHE[cache_key] = (time.time(), result)
        _COMPILE_CACHE.move_to_end(cache_key)
        while len(_COMPILE_CACHE) > _COMPILE_CACHE_MAX:
            _COMPILE_CACHE.popitem(last=False)
    return result


def serialize_runtime_result(result):
    publications = []
    for publication in result:
        registers = {}
        data = getattr(publication, "data", None)
        if data is not None:
            for name in data.keys():
                value = getattr(data, name)
                if hasattr(value, "get_counts"):
                    registers[name] = {str(state): int(count) for state, count in value.get_counts().items()}
        # One classical register keeps the historical `counts` key. Multiple
        # registers stay named so "00" from meas is never added to "00" from alpha.
        counts = next(iter(registers.values())) if len(registers) == 1 else {}
        publications.append({
            "counts": counts,
            "registers": registers,
            "metadata": getattr(publication, "metadata", {}),
        })
    first = publications[0] if publications else {"counts": {}, "registers": {}}
    return {
        "publications": publications,
        "counts": first["counts"],
        "registers": first["registers"],
        "metadata": {"result_coordinates": "classical", "bit_order": "q0_right", "key_encoding": "binary"},
    }


_SIM_CIRCUITS: OrderedDict[str, object] = OrderedDict()
_SIM_CACHE_MAX = 16
_SIM_CACHE_LOCK = threading.Lock()


def execute(job_id: str, payload: JobInput):
    started = time.perf_counter()
    with LOCK:
        job = get_stored_job(job_id)
        if not job or job["status"] == "cancelled":
            return
        update_stored_job(job_id, status="processing")
        with database() as connection:
            connection.execute("update jobs set attempts=attempts+1 where id=?", (job_id,))
    try:
        circuit, expanded_operations = load_circuit(payload.qasm)
        if circuit.num_qubits > MAX_QUBITS:
            raise ValueError(f"Circuit needs {circuit.num_qubits} qubits; worker limit is {MAX_QUBITS}")
        check_simulation_work(circuit, expanded_operations, payload.shots)
        simulator, device = backend()
        sim_key = f"{hashlib.sha256(payload.qasm.encode('utf-8')).hexdigest()}:{device}"
        with _SIM_CACHE_LOCK:
            compiled = _SIM_CIRCUITS.get(sim_key)
            if compiled is None:
                compiled = transpile(circuit, simulator, optimization_level=2)
                _SIM_CIRCUITS[sim_key] = compiled
                while len(_SIM_CIRCUITS) > _SIM_CACHE_MAX:
                    _SIM_CIRCUITS.popitem(last=False)
            else:
                _SIM_CIRCUITS.move_to_end(sim_key)
        result = simulator.run(compiled, shots=payload.shots).result()
        counts = {str(state): int(count) for state, count in result.get_counts(compiled).items()}
        probabilities = {state: count / payload.shots for state, count in counts.items()}
        status = "completed"
        result_payload = {"counts": counts, "probabilities": probabilities,
                          "shots": payload.shots, "backend": "qci-aer-gpu", "executionMs": round((time.perf_counter() - started) * 1000, 2),
                          "metadata": {"engine": "Qiskit Aer", "device": device, "qubits": circuit.num_qubits, "depth": compiled.depth(), "result_coordinates": "classical", "bit_order": "q0_right", "key_encoding": "binary"}}
        error_message = None
    except (ValueError, QiskitError) as error:
        status = "failed"
        result_payload = None
        error_message = str(error)
    except Exception:
        LOG.exception("Simulation failed for job %s", job_id)
        status = "failed"
        result_payload = None
        error_message = "Simulation failed on the worker."
    with LOCK:
        update_stored_job(job_id, status=status, result=result_payload, error=error_message, unless_cancelled=True)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    with database() as connection:
        connection.execute(
            "update jobs set status='failed',error=?,updated_at=? where status in ('submitted','processing') and attempts>=?",
            ("The job was interrupted repeatedly and will not be retried.", time.time(), MAX_JOB_ATTEMPTS),
        )
        rows = connection.execute("select id,qasm,shots from jobs where status in ('submitted','processing')").fetchall()
        connection.execute("update jobs set status='submitted',updated_at=? where status='processing'", (time.time(),))
    for row in rows:
        EXECUTOR.submit(execute, row["id"], JobInput(qasm=row["qasm"], shots=row["shots"]))
    yield


# No interactive documentation or schema: the only callers are QRouter and probes.
app = FastAPI(
    title="QRouter GPU Simulator", version="1.0.0", lifespan=lifespan,
    docs_url=None, redoc_url=None, openapi_url=None,
)
app.add_middleware(GZipMiddleware, minimum_size=1024)


@app.get("/health")
def health():
    try:
        name, device = backend_info()
        return {
            "status": "ok", "device": device, "backend": name,
            "gpuRequired": REQUIRE_GPU, "maxQubits": MAX_QUBITS,
            "maxShots": MAX_SHOTS, "workers": WORKERS, "activeJobs": active_job_count(),
        }
    except Exception:
        return JSONResponse(
            status_code=503,
            content={
                "status": "not_ready", "device": "unavailable", "gpuRequired": REQUIRE_GPU,
                "maxQubits": MAX_QUBITS, "maxShots": MAX_SHOTS,
                "workers": WORKERS, "activeJobs": active_job_count(),
            },
        )


@app.get("/metrics", dependencies=[Depends(authorize)])
def metrics():
    counts = job_status_counts()
    try:
        _, device = backend_info()
        ready = True
    except Exception:
        device = "unavailable"
        ready = False
    active = counts.get("submitted", 0) + counts.get("processing", 0)
    return {
        "ready": ready,
        "device": device,
        "uptimeSeconds": round(time.time() - STARTED_AT, 2),
        "workers": WORKERS,
        "activeJobs": active,
        "maxQueuedJobs": MAX_QUEUED_JOBS,
        "availableJobSlots": max(0, MAX_QUEUED_JOBS - active),
        "jobs": counts,
    }


@app.post("/v1/transpile", dependencies=[Depends(authorize)])
def transpile_circuit(payload: TranspileInput):
    try:
        return compile_circuit(payload)
    except (ValueError, QiskitError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        LOG.exception("Compilation failed")
        raise HTTPException(status_code=422, detail="Compilation failed on the worker.") from error


@app.post("/v1/providers/ibm/jobs", dependencies=[Depends(authorize)], status_code=202)
def create_ibm_job(payload: IbmJobInput):
    try:
        from qiskit_ibm_runtime import SamplerV2
        circuits = qpy.load(io.BytesIO(base64.b64decode(payload.qpy, validate=True)))
        if len(circuits) != 1:
            raise HTTPException(status_code=422, detail="Exactly one compiled circuit is required")
        backend = ibm_backend(payload.backend_name or os.environ.get("IBM_QUANTUM_BACKEND") or "ibm_fez")
        job = SamplerV2(mode=backend).run(circuits, shots=payload.shots)
        return {"id": job.job_id(), "status": "submitted"}
    except HTTPException:
        raise
    except Exception as error:
        LOG.exception("IBM Runtime submission failed")
        raise HTTPException(status_code=422, detail="IBM Runtime did not accept the job.") from error


@app.get("/v1/providers/ibm/jobs/{job_id}", dependencies=[Depends(authorize)])
def get_ibm_job(job_id: str):
    try:
        job = ibm_service().job(job_id)
        status = str(job.status()).split(".")[-1].lower()
        if status in {"done", "completed"}:
            return {"status": "completed", "result": serialize_runtime_result(job.result())}
        if status in {"error", "failed"}:
            LOG.warning("IBM Runtime job %s failed: %s", job_id, job.error_message())
            return {"status": "failed", "error": "IBM Runtime reported that the job failed."}
        if status in {"cancelled", "canceled"}:
            return {"status": "cancelled"}
        return {"status": "processing" if status in {"running", "executing"} else "submitted"}
    except Exception as error:
        LOG.exception("IBM Runtime status lookup failed")
        raise HTTPException(status_code=502, detail="IBM Runtime status is unavailable.") from error


@app.delete("/v1/providers/ibm/jobs/{job_id}", dependencies=[Depends(authorize)], status_code=204)
def cancel_ibm_job(job_id: str):
    try:
        ibm_service().job(job_id).cancel()
        return Response(status_code=204)
    except Exception as error:
        LOG.exception("IBM Runtime cancellation failed")
        raise HTTPException(status_code=502, detail="IBM Runtime could not cancel the job.") from error


@app.post("/v1/jobs", dependencies=[Depends(authorize)], status_code=202)
def create_job(payload: JobInput, idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key")):
    with LOCK:
        if idempotency_key:
            existing = get_idempotent_job(idempotency_key)
            if existing:
                return existing
        if active_job_count() >= MAX_QUEUED_JOBS:
            raise HTTPException(
                status_code=429,
                detail="Simulator queue is at capacity",
                headers={"Retry-After": "5"},
            )
        job_id = str(uuid.uuid4())
        job = insert_stored_job(job_id, payload, idempotency_key)
    EXECUTOR.submit(execute, job_id, payload)
    return job


@app.get("/v1/jobs/{job_id}", dependencies=[Depends(authorize)])
def get_job(job_id: str):
    job = get_stored_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.delete("/v1/jobs/{job_id}", dependencies=[Depends(authorize)], status_code=204)
def cancel_job(job_id: str):
    with LOCK:
        job = get_stored_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        if job["status"] not in {"submitted", "queued"}:
            raise HTTPException(status_code=409, detail="Job has already started")
        update_stored_job(job_id, status="cancelled")
    return Response(status_code=204)
