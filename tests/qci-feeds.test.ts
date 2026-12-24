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
