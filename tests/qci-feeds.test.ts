import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/qci/v2/sources/awsPricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qci/v2/sources/awsPricing")>()),
  fetchBraketPriceCard: vi.fn(async () => {
    throw new Error("offline in tests");
  }),
}));

import { fetchAllMetrics } from "@/lib/providers";
import { ibm } from "@/lib/providers/ibm";
import { ionq } from "@/lib/providers/ionq";
import { mapDeviceToMetrics } from "@/lib/providers/braket";
import { extractTwoQFidelity } from "@/lib/providers/iqm";
import { collectDeviceObservations } from "@/lib/qci/v2/collect";

describe("index feed failures", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports a failed feed without stopping the others, and hides credentials", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(ibm, "fetchMetrics").mockRejectedValue(
      new Error("IAM auth failed (401): Bearer abc.def-123 for crn:v1:bluemix:public:quantum-computing:us-east:a/1234::"),
    );
    vi.spyOn(ionq, "fetchMetrics").mockResolvedValue([]);
    const problems: Array<[string, string | null]> = [];

    await expect(
      fetchAllMetrics({ ibm: "k", ionq: "k" }, new Date(), (name, detail) => problems.push([name, detail])),
    ).resolves.toEqual([]);

    expect(problems.map(([name]) => name).sort()).toEqual([ibm.name, ionq.name].sort());
    const failed = problems.find(([name]) => name === ibm.name)?.[1] ?? "";
    expect(failed).toContain("IAM auth failed (401)");
    expect(failed).not.toMatch(/abc\.def-123|a\/1234/);
    expect(problems.find(([name]) => name === ionq.name)?.[1]).toBeNull();
  });

  it("names the failed feed and the machines that went unreported in the run warnings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(ibm, "fetchMetrics").mockRejectedValue(new Error("IBM backends request failed (403)"));

    const { warnings, missing } = await collectDeviceObservations({ ibm: "k" });

    expect(warnings).toContain(`${ibm.name} feed unavailable: IBM backends request failed (403)`);
    expect(missing.length).toBeGreaterThan(0);
    expect(warnings).toContain(`Not reported live by any feed today: ${missing.join(", ")}.`);
  });
});

describe("reading IBM's backend list", () => {
  it("takes the error rate and status from the shapes IBM sends", async () => {
    const { mapBackendToMetrics } = await import("@/lib/providers/ibm");
    const metric = mapBackendToMetrics({
      name: "ibm_x", qubits: 156, status: { name: "online", reason: "" },
      performance_metrics: { two_q_error_median: { value: 0.0025, unit: "" } },
      wait_time_seconds: { average: 90 },
    });
    expect(metric.fid2q).toBeCloseTo(0.9975, 10);
    expect(metric.queueSeconds).toBe(90);
    expect(metric.estimated?.fid2q).toBe(false);
  });

  it("marks the error rate as a stand-in when IBM sends none", async () => {
    const { mapBackendToMetrics } = await import("@/lib/providers/ibm");
    expect(mapBackendToMetrics({ name: "ibm_x", qubits: 156 }).estimated?.fid2q).toBe(true);
  });
});

describe("accuracy is the typical qubit pair, never the best one", () => {
  const pair = (kind: string, qubits: string, value: number) => ({ dut_field: `metrics.${kind}.${qubits}.fidelity:par=d2`, value });

  it("takes IQM's median interleaved CZ figure and ignores the Clifford one", () => {
    const set = {
      created_timestamp: new Date().toISOString(),
      observations: [
        pair("rb.clifford.uz_cz", "QB1__QB2", 0.9),
        pair("irb.cz.slepian_crf", "QB1__QB2", 0.95),
        pair("irb.cz.slepian_crf", "QB2__QB3", 0.99),
        pair("irb.cz.slepian_crf", "QB3__QB4", 0.999),
      ],
    };
    expect(extractTwoQFidelity(set)).toBe(0.99);
    expect(extractTwoQFidelity({ observations: [] })).toBeNull();
    // Old, undated and invalid figures are not current readings.
    expect(extractTwoQFidelity({ ...set, created_timestamp: "2025-01-01T00:00:00Z" })).toBeNull();
    expect(extractTwoQFidelity({ observations: set.observations })).toBeNull();
    expect(extractTwoQFidelity({ ...set, invalid: true })).toBeNull();
    const mostlyOld = set.observations.map((o, i) => ({ ...o, created_timestamp: i < 3 ? "2025-01-01T00:00:00Z" : new Date().toISOString() }));
    expect(extractTwoQFidelity({ observations: mostlyOld })).toBeNull();
  });

  it("uses a current AWS calibration and flags the stand-in when there is none", () => {
    const dated = { service: { updatedAt: new Date().toISOString() } };
    const caps = { ...dated, paradigm: { qubitCount: 12 }, standardized: { twoQubitGateFidelity: [{ fidelity: 0.985 }] } };
    const measured = mapDeviceToMetrics({ providerName: "AQT", deviceName: "IBEX Q1" }, caps);
    expect(measured).toMatchObject({ fid2q: 0.985, fid2qBasis: "median" });
    expect(measured.estimated?.fid2q).toBe(false);
    const none = mapDeviceToMetrics({ providerName: "QuEra", deviceName: "Aquila" }, { ...dated, paradigm: { qubitCount: 256 } });
    expect(none.estimated?.fid2q).toBe(true);
    expect(none.fid2qBasis).toBeUndefined();
  });
});
