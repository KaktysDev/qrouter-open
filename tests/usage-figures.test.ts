import { describe, expect, it } from "vitest";
import { jobShots, jobSpend, jobState } from "@/app/dashboard/usage/figures";

const job = (status: string, shots: number, ledger_entries: Array<{ type: string; amount: number }>) => ({ status, shots, ledger_entries });
const jobs = [
  // Reserved 2.00, charged 1.25.
  job("completed", 1000, [{ type: "reserve", amount: -2 }, { type: "charge", amount: -1.25 }]),
  job("failed", 2000, [{ type: "reserve", amount: -3 }, { type: "release", amount: 3 }]),
  job("cancelled", 4000, []),
  job("queued", 8000, [{ type: "reserve", amount: -4 }]),
  job("awaiting_payment", 16000, []),
  job("processing", 32000, [{ type: "reserve", amount: -5 }]),
];

describe("usage figures", () => {
  it("counts money and shots only for completed jobs, at what was charged", () => {
    expect(jobs.map(jobSpend)).toEqual([1.25, 0, 0, 0, 0, 0]);
    expect(jobs.map(jobShots)).toEqual([1000, 0, 0, 0, 0, 0]);
  });

  it("does not call a waiting job running", () => {
    expect(jobs.map((item) => jobState(item.status))).toEqual(["done", "failed", "failed", "waiting", "waiting", "running"]);
  });
});
