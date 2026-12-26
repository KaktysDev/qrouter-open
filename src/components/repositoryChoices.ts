// Small decisions of the repository screens, kept apart from the components so
// they can be tested.

import { getBackend } from "@/lib/qrouter/catalog";

/** What an import error says to the customer. Without a GitHub App, only public repositories work. */
export function repositoryHint(message: string, canConnect: boolean): string {
  if (/load failed|failed to fetch|fetch failed|network(?: request)? failed/i.test(message)) {
    return "QRouter could not reach the repository import service. Please try again.";
  }
  if (!canConnect) return message.replace(/Private repositories require a GitHub App connection.*$/i, "Only public repositories can be imported.");
  if (/rate limit/i.test(message)) {
    return `${message} Connect GitHub to use your installation's higher API limit.`;
  }
  if (/not found/i.test(message)) {
    return `${message} Check the name, or connect GitHub before scanning a private repository.`;
  }
  return message;
}

/** The project a "Deploy" link asked for, else the newest one. */
export function startingProjectId(projects: Array<{ id: string }>, requested: string | null): string {
  return projects.find((project) => project.id === requested)?.id ?? projects[0]?.id ?? "";
}

export const DEPLOY_TARGETS = [
  { id: "auto", label: "auto" },
  { id: "qci-aer-gpu", label: "QCI Aer CPU" },
  { id: "ionq-simulator", label: "IonQ Simulator" },
  { id: "ibm-fez", label: "IBM Fez" },
  { id: "ionq-forte-1", label: "IonQ Forte 1" },
  { id: "iqm-garnet", label: "IQM Garnet" },
];

const isTarget = (id: string | undefined): id is string =>
  Boolean(id) && (DEPLOY_TARGETS.some((target) => target.id === id) || Boolean(getBackend(id!)));

/**
 * The asked-for machine when it exists, else the saved one untouched: a machine
 * on the customer's own account need not be in the catalog.
 */
export function deployTarget(requested: string | undefined, saved: string): string {
  return isTarget(requested) ? requested : saved || "auto";
}

/** The usual choices, plus the current machine when it is not one of them. */
export function deployTargetOptions(current: string): Array<{ id: string; label: string }> {
  if (DEPLOY_TARGETS.some((target) => target.id === current)) return DEPLOY_TARGETS;
  return [...DEPLOY_TARGETS, { id: current, label: getBackend(current)?.displayName ?? current }];
}
