// How a machine's reported figures read on screen. No server imports, so client
// components can use it. Anything the maker did not report is a dash.

import type { Machine } from "./machines";

/** The reported figures for one catalog target, where the index knows the machine. */
export type MachineFigures = Pick<Machine, "accuracy" | "state" | "queue">;

export function queueText(figures: MachineFigures | undefined): string {
  if (!figures) return "—";
  const { state, queue } = figures;
  if (state === "offline") return "Offline";
  const jobs = queue?.jobs ? `${queue.jobs.toLocaleString("en-US")}${queue.atLeast ? "+" : ""} job${queue.jobs === 1 ? "" : "s"}` : null;
  // A paused machine takes jobs but runs none, so its wait means nothing.
  if (state === "paused") return jobs ? `${jobs} · paused` : "Paused";
  if (queue?.seconds !== undefined) {
    const s = queue.seconds;
    return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
  }
  return jobs ?? (queue?.jobs === 0 ? "No queue" : "—");
}

export function accuracyText(figures: MachineFigures | undefined): string {
  const accuracy = figures?.accuracy;
  return typeof accuracy === "number" ? `${(accuracy * 100).toFixed(2)}%` : "—";
}

/**
 * Order for "shortest queue": nothing waiting, then published waits, then job
 * counts (a count cannot be turned into a wait), then paused, then unknown.
 */
export function queueRank(figures: MachineFigures | undefined): number {
  if (!figures || figures.state === "offline") return Infinity;
  const { state, queue } = figures;
  const group = (n: number, within: number) => n * 1e12 + within;
  if (state === "paused") return group(3, queue?.jobs ?? 0);
  if (queue?.jobs === 0) return 0;
  if (queue?.seconds !== undefined) return group(1, queue.seconds);
  if (queue?.jobs !== undefined) return group(2, queue.jobs);
  return Infinity;
}
