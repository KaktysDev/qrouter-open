import base64
import io
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from qiskit import qpy

import app as worker
from app import JobInput, TranspileInput, TranspileTarget, compile_circuit, execute, get_stored_job, insert_stored_job, load_circuit


BELL = '''OPENQASM 2.0;
include "qelib1.inc";
qreg q[2];
creg c[2];
h q[0];
cx q[0],q[1];
measure q -> c;'''


class CompilerTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = worker.JOB_DB_PATH
        self.original_token = worker.TOKEN
        self.original_require_gpu = worker.REQUIRE_GPU
        self.original_max_queued_jobs = worker.MAX_QUEUED_JOBS
        worker.JOB_DB_PATH = f"{self.temp_dir.name}/jobs.sqlite3"
        worker.TOKEN = "test-worker-token"
        worker.REQUIRE_GPU = False
        worker.MAX_QUEUED_JOBS = 10
        worker._BACKEND_INFO = None
        worker._COMPILE_CACHE.clear()
        worker._IBM_BACKENDS.clear()
        worker._SIM_CIRCUITS.clear()
        worker.initialize_database()
        self.client = TestClient(worker.app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        worker.JOB_DB_PATH = self.original_db_path
        worker.TOKEN = self.original_token
        worker.REQUIRE_GPU = self.original_require_gpu
        worker.MAX_QUEUED_JOBS = self.original_max_queued_jobs
        self.temp_dir.cleanup()

    def wait_for_job(self, job_id):
        for _ in range(100):
            job = get_stored_job(job_id)
            if job and job["status"] in {"completed", "failed", "cancelled"}:
                return job
            time.sleep(0.02)
        self.fail(f"Job {job_id} did not finish")

    def test_executes_bell_circuit_on_an_available_aer_device(self):
        job_id = "test-bell"
        payload = JobInput(qasm=BELL, shots=128)
        try:
            insert_stored_job(job_id, payload)
        except Exception:
            pass
        execute(job_id, payload)
        job = get_stored_job(job_id)
        self.assertEqual(job["status"], "completed")
        self.assertEqual(sum(job["result"]["counts"].values()), 128)
        self.assertTrue(set(job["result"]["counts"]).issubset({"00", "11"}))
        self.assertEqual(job["result"]["metadata"]["result_coordinates"], "classical")

    def test_swapped_measurements_return_classical_memory(self):
        source = BELL.replace("h q[0];\ncx q[0],q[1];\nmeasure q -> c;", "x q[0];\nmeasure q[0] -> c[1];\nmeasure q[1] -> c[0];")
        payload = JobInput(qasm=source, shots=16)
        insert_stored_job("swapped-measurements", payload)
        execute("swapped-measurements", payload)
        result = get_stored_job("swapped-measurements")["result"]
        self.assertEqual(result["counts"], {"10": 16})
        self.assertEqual(result["metadata"]["result_coordinates"], "classical")

    def test_layout_uses_numeric_logical_indices_and_includes_routing_once(self):
        class FinalLayout:
            def final_index_layout(self, filter_ancillas):
                self.assert_filter = filter_ancillas
                return [2, 0]
        class Compiled:
            layout = FinalLayout()
        result = worker.serialize_layout(Compiled())
        self.assertEqual(result["logicalToPhysical"], {"0": 2, "1": 0})
        self.assertEqual(result["routingPermutation"], [])

    def test_reuses_a_persisted_job_for_the_same_idempotency_key(self):
        payload = JobInput(qasm=BELL, shots=16)
        first = worker.create_job(payload, "simulator-idempotency-test")
        second = worker.create_job(payload, "simulator-idempotency-test")
        self.assertEqual(first["id"], second["id"])
        self.wait_for_job(first["id"])

    def test_http_job_contract_requires_auth_and_returns_results(self):
        unauthorized = self.client.post("/v1/jobs", json={"qasm": BELL, "shots": 32})
        self.assertEqual(unauthorized.status_code, 401)

        response = self.client.post(
            "/v1/jobs",
            headers={"Authorization": "Bearer test-worker-token", "Idempotency-Key": "http-contract"},
            json={"qasm": BELL, "shots": 32},
        )
        self.assertEqual(response.status_code, 202)
        job_id = response.json()["id"]
        job = self.wait_for_job(job_id)
        self.assertEqual(job["status"], "completed")
        self.assertEqual(sum(job["result"]["counts"].values()), 32)
        status = self.client.get(f"/v1/jobs/{job_id}", headers={"Authorization": "Bearer test-worker-token"})
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["result"]["metadata"]["engine"], "Qiskit Aer")

    def test_each_caller_can_have_its_own_token(self):
        def status(token):
            return self.client.get("/metrics", headers={"Authorization": f"Bearer {token}"}).status_code

        with patch.object(worker, "EXTRA_TOKENS", ["second-caller-token", worker.EXAMPLE_TOKEN]):
            self.assertEqual(status("test-worker-token"), 200)
            self.assertEqual(status("second-caller-token"), 200)
            self.assertEqual(status("some-other-token"), 401)
            self.assertEqual(status(""), 401)
            # The value from the example file is never accepted.
            self.assertEqual(status(worker.EXAMPLE_TOKEN), 401)
        self.assertEqual(status("second-caller-token"), 401)

    def test_reports_authenticated_capacity_metrics(self):
        response = self.client.get("/metrics", headers={"Authorization": "Bearer test-worker-token"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["maxQueuedJobs"], 10)
        self.assertIn(response.json()["device"], {"CPU", "GPU"})
        self.assertEqual(self.client.get("/metrics").status_code, 401)

    def test_gpu_required_health_fails_when_aer_has_no_gpu(self):
        with patch.object(worker, "REQUIRE_GPU", True), patch.object(worker.AerSimulator, "available_devices", return_value=("CPU",)):
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["status"], "not_ready")

    def test_health_keeps_the_device_error_in_the_server_log(self):
        failure = patch.object(worker.AerSimulator, "available_devices", side_effect=RuntimeError("/dev/nvidia0 missing"))
        with patch.object(worker, "REQUIRE_GPU", True), failure, self.assertLogs("qrouter.worker", "WARNING") as logged:
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("nvidia0", response.text)
        self.assertIn("nvidia0", "\n".join(logged.output))

    def test_serves_no_interactive_documentation(self):
        for path in ("/docs", "/redoc", "/openapi.json"):
            self.assertEqual(self.client.get(path).status_code, 404)

    def test_rejects_new_jobs_when_queue_is_at_capacity(self):
        worker.MAX_QUEUED_JOBS = 1
        insert_stored_job("queued-job", JobInput(qasm=BELL, shots=16))
        response = self.client.post(
            "/v1/jobs",
            headers={"Authorization": "Bearer test-worker-token"},
            json={"qasm": BELL, "shots": 16},
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "5")

    def test_compiles_starmon_cz_basis_on_the_plus_topology(self):
        result = compile_circuit(TranspileInput(
            qasm=BELL,
            target=TranspileTarget(
                backend_id="qi-starmon-5",
                provider="quantum-inspire",
                num_qubits=5,
                basis_gates=["x", "y", "z", "h", "rx", "ry", "rz", "cz", "measure"],
                connectivity="custom",
                coupling_map=[[0, 2], [2, 0], [1, 2], [2, 1], [2, 3], [3, 2], [2, 4], [4, 2]],
            ),
            optimization_level=1,
        ))
        self.assertGreaterEqual(result["after"]["qubits"], 2)
        operations = result["after"]["operations"]
        self.assertIn("cz", operations)
        self.assertNotIn("cx", operations)

    def test_a_programs_own_gate_keeps_its_meaning_when_it_shares_a_built_in_name(self):
        from qiskit.quantum_info import Statevector

        line = [[0, 1], [1, 0]]
        targets = [("all-to-all", None, ["x", "h", "sx", "rx", "ry", "rz", "cx", "cz", "swap"]), ("custom", line, ["rx", "rz", "cz"])]
        # Each gate is really a CNOT, or for sx a plain X, so the answer is always |11>.
        programs = [f"gate {name} a,b {{ CX a,b; }}\nqreg q[2];\nU(pi,0,pi) q[0];\n{name} q[0],q[1];" for name in ("swap", "iswap", "ecr", "cs")]
        programs.append("gate sx a { U(pi,0,pi) a; }\nqreg q[2];\nsx q[0];\nsx q[1];")
        for body in programs:
            for connectivity, coupling, basis in targets:
                for level in (0, 2, 3):
                    compiled = compile_circuit(TranspileInput(
                        qasm=f'OPENQASM 2.0;\ninclude "qelib1.inc";\n{body}\n',
                        optimization_level=level,
                        target=TranspileTarget(backend_id="t", provider="local", num_qubits=2, basis_gates=basis,
                                               connectivity=connectivity, coupling_map=coupling),
                    ))
                    exported, _ = load_circuit(compiled["qasm"])
                    self.assertAlmostEqual(Statevector(exported).probabilities()[3], 1.0, msg=f"{body} {connectivity} {level}")

    def test_keeps_qubit_order_and_accepts_swap_on_fully_connected_targets(self):
        defined = "gate swap a,b { cx a,b; cx b,a; cx a,b; }\n"
        for definition in ("", defined):
            source = ('OPENQASM 2.0;\ninclude "qelib1.inc";\n' + definition
                      + "qreg q[2];\ncreg c[2];\nx q[0];\nswap q[0],q[1];\nmeasure q -> c;")
            for level in (0, 1, 2, 3):
                with self.subTest(own_definition=bool(definition), level=level):
                    result = compile_circuit(TranspileInput(
                        qasm=source,
                        target=TranspileTarget(
                            backend_id="qci-aer-gpu", provider="qci", num_qubits=30,
                            basis_gates=["x", "h", "rz", "cx", "swap", "measure"],
                            connectivity="all-to-all",
                        ),
                        optimization_level=level,
                    ))
                    self.assertIn("measure q[0] -> c[0];", result["qasm"])
                    self.assertIn("measure q[1] -> c[1];", result["qasm"])
                    moved = (result["layout"] or {}).get("logicalToPhysical", {})
                    self.assertTrue(all(int(key) == value for key, value in moved.items()))

    def test_compiles_to_coupling_map_and_round_trips_qpy(self):
        result = compile_circuit(TranspileInput(
            qasm=BELL,
            target=TranspileTarget(
                backend_id="test-line",
                provider="test",
                num_qubits=3,
                basis_gates=["rz", "sx", "x", "cx"],
                connectivity="custom",
                coupling_map=[[0, 1], [1, 0], [1, 2], [2, 1]],
            ),
            optimization_level=2,
        ))
        circuit = qpy.load(io.BytesIO(base64.b64decode(result["providerProgram"]["data"])))[0]
        self.assertEqual(result["artifactQasm"].splitlines()[0], "OPENQASM 3.0;")
        self.assertEqual(circuit.num_qubits, 3)
        self.assertEqual(circuit.count_ops()["cx"], 1)

    def test_skips_qasm3_for_ionq_and_reuses_compile_cache(self):
        payload = TranspileInput(
            qasm=BELL,
            target=TranspileTarget(
                backend_id="ionq-aria-1",
                provider="ionq",
                num_qubits=25,
                basis_gates=["x", "y", "z", "h", "rx", "ry", "rz", "cx", "measure"],
                connectivity="all-to-all",
            ),
            optimization_level=1,
            verify_equivalence=False,
        )
        first = compile_circuit(payload)
        second = compile_circuit(payload)
        self.assertIsNone(first["artifactQasm"])
        self.assertEqual(first["qasm"], second["qasm"])
        self.assertEqual(first["providerProgram"], second["providerProgram"])

    def test_compile_cache_key_includes_ibm_revision(self):
        payload = TranspileInput(
            qasm=BELL,
            target=TranspileTarget(
                backend_id="ibm-brisbane",
                provider="ibm",
                backend_name="ibm_brisbane",
                num_qubits=127,
                basis_gates=["x", "sx", "rz", "cz", "measure"],
                connectivity="target",
            ),
        )
        left = worker._compile_cache_key(payload, "1.2.3")
        right = worker._compile_cache_key(payload, "1.2.4")
        same = worker._compile_cache_key(payload, "1.2.3")
        self.assertEqual(left, same)
        self.assertNotEqual(left, right)

    def test_backend_info_retries_after_a_cached_failure(self):
        worker._BACKEND_INFO = (False, None, "GPU missing", time.time() - 1)
        name, device = worker.backend_info()
        self.assertTrue(name)
        self.assertIn(device, {"CPU", "GPU"})

    def test_rejects_unknown_hardware_topology(self):
        with self.assertRaisesRegex(ValueError, "requires a live provider target"):
            compile_circuit(TranspileInput(
                qasm=BELL,
                target=TranspileTarget(
                    backend_id="unknown-qpu",
                    provider="test",
                    num_qubits=3,
                    basis_gates=["rz", "sx", "x", "cx"],
                    connectivity="target",
                ),
            ))


if __name__ == "__main__":
    unittest.main()
