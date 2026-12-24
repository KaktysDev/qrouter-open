/**
 * True while the dispatcher holds a job under a live lease. Its outcome at the
 * provider is not known yet, so a cancellation waits until it is.
 */
export function submissionInFlight(job: { status?: unknown; lease_expires_at?: unknown }): boolean {
  return job.status === "dispatching"
    && typeof job.lease_expires_at === "string"
    && Date.parse(job.lease_expires_at) > Date.now();
}

export const SUBMITTING_MESSAGE = "The job is being submitted to the provider. Retry the cancellation in a moment.";
