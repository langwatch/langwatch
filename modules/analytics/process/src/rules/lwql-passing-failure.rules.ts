import { HandledError } from "@langwatch/handled-error";

import { isUnreachableServerRefusal } from "./lwql-unreachable-server.rules.ts";

/** A handled store outage that clears once the store is back, though it is not marked so. */
const PASSING_HANDLED_CODES: ReadonlySet<string> = new Set(["clickhouse_unavailable"]);

/**
 * Node's own socket codes for a connection refused, dropped or timed out: the same for Redis and
 * ClickHouse, so no store client is named here.
 */
const DROPPED_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
]);

/** What a proxy answers when the server behind it did not: the link is down, not the statement. */
const NO_UPSTREAM_STATUSES: ReadonlySet<number> = new Set([502, 503]);

/** The ClickHouse driver's own request timeout, which carries no code. */
const DRIVER_TIMEOUT_MESSAGE = "Timeout error.";

/**
 * Whether a read failed for a reason a retry can clear: a refused or dropped connection, a
 * proxy's 502 or 503, the driver's timeout, an unreachable server, a store outage, or a refusal
 * marked retryable. Anything else, such as a missing route variable, lasts until it is fixed.
 */
export function isPassingReadFailure(error: unknown): boolean {
  if (isUnreachableServerRefusal(error)) return true;
  if (HandledError.isHandled(error)) {
    return error.retryable || PASSING_HANDLED_CODES.has(error.code);
  }
  return isDroppedConnection(error);
}

function isDroppedConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, statusCode, status } = error as {
    code?: unknown;
    statusCode?: unknown;
    status?: unknown;
  };
  const isTransportCode = typeof code === "string" && DROPPED_CONNECTION_CODES.has(code);
  const httpStatus = statusCode ?? status;
  const isNoUpstream = typeof httpStatus === "number" && NO_UPSTREAM_STATUSES.has(httpStatus);
  return isTransportCode || isNoUpstream || error.message === DRIVER_TIMEOUT_MESSAGE;
}
