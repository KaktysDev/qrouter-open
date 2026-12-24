// Failures from services QRouter calls. Their response bodies can name the
// platform's own accounts, so they are logged here and callers get only the
// service, the status and a fixed reason.

import { logRedactedError } from "./log";

export class UpstreamError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "UpstreamError";
  }
}

export function upstreamReason(status?: number): string {
  if (status === 401 || status === 403) return "The provider refused this deployment's access.";
  if (status === 402) return "The provider declined the request for billing reasons.";
  if (status === 404) return "The requested resource or model was not found.";
  if (status === 408 || status === 504) return "The provider timed out.";
  if (status === 429) return "The provider is rate limiting requests.";
  if (status && status >= 500) return "The provider had an internal error.";
  return "The provider did not accept the request.";
}

export function logUpstreamFailure(context: string, detail: unknown): void {
  logRedactedError(context, detail instanceof Error ? detail : new Error(String(detail).slice(0, 600)));
}

/** For a non-2xx response: `label` says what failed, for example "IonQ rejected the job". */
export async function upstreamHttpError(label: string, response: Response): Promise<UpstreamError> {
  let body = "";
  try {
    body = await response.text();
  } catch {
    /* no readable body */
  }
  logUpstreamFailure(label, `HTTP ${response.status} ${body}`);
  return new UpstreamError(`${label} (${response.status}). ${upstreamReason(response.status)}`, response.status);
}

/** For vendor SDK calls, whose error text quotes account and resource identifiers. */
export async function upstreamSdkCall<T>(label: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    logUpstreamFailure(label, error);
    const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
    const name = error instanceof Error && /^[A-Za-z]{1,64}$/.test(error.name) ? error.name : "request error";
    throw new UpstreamError(`${label} (${status ? `${status} ` : ""}${name}). ${upstreamReason(status)}`, status);
  }
}
