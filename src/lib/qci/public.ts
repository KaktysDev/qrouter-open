// What the open index publishes about itself: where it lives and on what terms.

import type { SeriesPoint } from "./v2/store";

/**
 * Address of the public index page. `/qci` works on any deployment; set
 * NEXT_PUBLIC_QCI_URL once the subdomain is attached (for example
 * https://qci.qrouter.app) and every link follows.
 */
export const QCI_URL = process.env.NEXT_PUBLIC_QCI_URL || "/qci";

export const QCI_LICENSE = {
  id: "CC-BY-4.0",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Quantum Compute Index by QRouter",
} as const;

/** The history as CSV. Every field is a number, a date or a fixed word. */
export function qciCsv(series: SeriesPoint[]): string {
  const rows = series.map((point) =>
    [new Date(point.time * 1000).toISOString().slice(0, 10), point.value, point.coverage, point.status].join(","),
  );
  return ["date,usd_per_qpu_hour,coverage,status", ...rows].join("\n") + "\n";
}
