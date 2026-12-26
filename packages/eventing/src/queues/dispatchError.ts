import { nowEpochMs, toEpochMs } from "@langwatch/time";
/** Typed error to signal if a dispatch failure is retryable (see ADR-027). */
export class DispatchError extends Error {
  readonly retryable: boolean;
  readonly cause?: unknown;
  /**
   * Optional minimum backoff before the next attempt, in ms — set from a
   * receiver's `Retry-After` (ADR-040 §5). The retry scheduler treats it as a
   * FLOOR over its own exponential backoff — can lengthen, never shorten.
   */
  readonly retryAfterMs?: number;
  /**
   * The remediation sentence, written for a customer, when this rejection has
   * one (e.g. "the bot isn't in that channel"). A transport failure never
   * relays `message` (internals); at most fixed copy naming its kind is set.
   */
  readonly customerMessage?: string;
  /**
   * The receiver refused for its rate limit (HTTP 429 or the provider's own
   * rate-limit code): a wait on its capacity, which spends no delivery attempt.
   */
  readonly rateLimited: boolean;
  /**
   * Something the delivery must check first could not be read, such as the project's privacy
   * policy. It says nothing about the message, so the outbox waits without spending an attempt.
   */
  readonly awaitsCheck: boolean;

  constructor({
    message,
    retryable,
    cause,
    retryAfterMs,
    customerMessage,
    rateLimited = false,
    awaitsCheck = false,
  }: {
    message: string;
    retryable: boolean;
    cause?: unknown;
    retryAfterMs?: number;
    customerMessage?: string;
    rateLimited?: boolean;
    awaitsCheck?: boolean;
  }) {
    super(message);
    this.name = "DispatchError";
    this.retryable = retryable;
    this.cause = cause;
    this.retryAfterMs = retryAfterMs;
    this.customerMessage = customerMessage;
    this.rateLimited = rateLimited;
    this.awaitsCheck = awaitsCheck;
  }
}

/**
 * Parse an HTTP `Retry-After` header into milliseconds. Supports both the
 * delta-seconds and HTTP-date forms; returns undefined for a missing,
 * unparseable, or past value. Capped so a hostile receiver can't pin a job for hours.
 */
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000; // 1h
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  now: number = nowEpochMs(),
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const ms = parseInt(trimmed, 10) * 1000;
    return Math.min(ms, MAX_RETRY_AFTER_MS);
  }
  // A signed number is neither form; `new Date("-9999")` would read it as a year.
  if (/^[+-]/.test(trimmed)) return undefined;
  const date = toEpochMs(trimmed);
  if (Number.isNaN(date)) return undefined;
  const delta = date - now;
  if (delta <= 0) return undefined;
  return Math.min(delta, MAX_RETRY_AFTER_MS);
}

export function isDispatchError(error: unknown): error is DispatchError {
  return error instanceof DispatchError;
}

/**
 * Whether an HTTP status warrants a retry, per ADR-027:
 *   - 429 (rate limited) and 5xx (server error) → retry with backoff
 *   - any other 4xx → terminal (revoked webhook, bad request, auth failure)
 */
export function isRetryableHttpStatus(status: number): boolean {
  if (status === 429) return true;
  return status >= 500 && status < 600;
}

function readPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || (typeof current !== "object" && typeof current !== "function")) {
      return undefined;
    }
    current = Reflect.get(current, key);
  }
  return current;
}

/** Best-effort extraction of HTTP status from dispatch provider errors. */
export function extractHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = readPath(error, ["code"]);
  const candidates = [
    readPath(error, ["$metadata", "httpStatusCode"]),
    readPath(error, ["response", "status"]),
    readPath(error, ["response", "statusCode"]),
    readPath(error, ["statusCode"]),
    readPath(error, ["status"]),
    readPath(error, ["original", "response", "status"]),
    readPath(error, ["original", "response", "statusCode"]),
    typeof code === "number" ? code : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && candidate >= 100 && candidate < 600) {
      return candidate;
    }
  }
  return undefined;
}

/** Convert raw dispatch failure to DispatchError with retryable decision from HTTP status. */
export function toDispatchError(
  error: unknown,
  {
    message,
    retryable: retryableOverride,
    customerMessage,
  }: { message: string; retryable?: boolean; customerMessage?: string },
): DispatchError {
  if (isDispatchError(error)) return error;
  if (retryableOverride !== undefined) {
    return new DispatchError({
      message,
      retryable: retryableOverride,
      cause: error,
      customerMessage,
    });
  }
  const status = extractHttpStatus(error);
  const retryable = status === undefined ? true : isRetryableHttpStatus(status);
  return new DispatchError({
    message,
    retryable,
    cause: error,
    customerMessage,
    rateLimited: status === 429,
  });
}
