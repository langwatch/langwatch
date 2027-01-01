/**
 * When a synchronous engine invoke may be sent again: only when the failure proves the
 * function never started, so a retry cannot run the customer's code twice.
 * @see specs/nlp-go/lambda-invoke-response-contract.feature
 */

/** Total attempts for an invoke refused before it started; rides out a cold fleet's burst. */
export const NLP_INVOKE_MAX_ATTEMPTS = 6;

const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;

/** The control plane refusing the invoke outright, before the function ran. */
const INVOKE_REFUSED_ERROR_NAMES = new Set([
  "TooManyRequestsException",
  "ThrottlingException",
  "EC2ThrottledException",
]);

/** Socket errors raised while connecting, so no request bytes reached the service. */
const CONNECT_FAILED_ERROR_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** Total attempts for a studio run nothing answered: about 31 seconds, for an engine restart. */
export const NLP_CONNECT_MAX_ATTEMPTS = 8;

/** Socket errors raised once connected, so the service may have run the request. */
const CONNECTION_LOST_ERROR_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET"]);

type InvokeFailure = { name?: unknown; code?: unknown; cause?: { code?: unknown } | null } | null;

/** Whether AWS refused the invoke for load; an invoke that still throws was already retried. */
export function isInvokeThrottled(error: unknown): boolean {
  return error instanceof Error && INVOKE_REFUSED_ERROR_NAMES.has(error.name);
}

/** The error's own code and its cause's: `fetch` keeps the socket's code on the cause. */
function errorCodesOf(error: unknown): string[] {
  const failure = (typeof error === "object" ? error : null) as InvokeFailure;
  return [failure?.code, failure?.cause?.code].filter((code) => typeof code === "string");
}

/** Whether no connection was made, so no request bytes reached the service. */
export function connectionNeverMade(error: unknown): boolean {
  return errorCodesOf(error).some((code) => CONNECT_FAILED_ERROR_CODES.has(code));
}

/** Whether a connection broke once made; `fetch` calls a body cut short "terminated". */
export function connectionWasLost(error: unknown): boolean {
  if (error instanceof TypeError && error.message === "terminated") return true;
  return errorCodesOf(error).some((code) => CONNECTION_LOST_ERROR_CODES.has(code));
}

/** True only for a failure that proves the function never started; anything else is ambiguous. */
export function invokeNeverStarted(error: unknown): boolean {
  const failure = (typeof error === "object" ? error : null) as InvokeFailure;
  const name = failure?.name;
  if (typeof name === "string" && INVOKE_REFUSED_ERROR_NAMES.has(name)) return true;

  return connectionNeverMade(error);
}

/** The wait before attempt `attempt + 1`: doubling from 500ms, capped at 8s. */
export function invokeRetryDelayMs(attempt: number): number {
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), RETRY_MAX_DELAY_MS);
}
