import { HandledError } from "@langwatch/handled-error";

import { isUnreachableServerRefusal } from "./lwql-unreachable-server.rules.ts";

/** A handled store outage that clears once the store is back, though it is not marked so. */
const PASSING_HANDLED_CODES: ReadonlySet<string> = new Set(["clickhouse_unavailable"]);

/**
 * Node's socket codes for a lost connection, the same for Redis and ClickHouse; the query-error
 * mapper reads this list too. It mirrors `TRANSIENT_NETWORK_CODES` in
 * packages/clickhouse-client/src/resilience.ts plus ENOTFOUND; rules may not import that client.
 */
export const DROPPED_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
]);

/**
 * Prisma's codes for a database it cannot reach or a pool that timed out: P1001 unreachable,
 * P1002 timed out, P1008 operation timed out, P1017 connection closed, P2024 pool timeout.
 */
const DATABASE_UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
]);

/** What a proxy answers when the server behind it did not: the link is down, not the statement. */
const NO_UPSTREAM_STATUSES: ReadonlySet<number> = new Set([502, 503]);

/** The ClickHouse driver's own request timeout, which carries no code. */
const DRIVER_TIMEOUT_MESSAGE = "Timeout error.";

/**
 * ioredis 5's words for a lost connection. Standalone and cluster clients keep reconnecting with
 * the offline queue on, so an outage mostly leaves a read waiting. Queued reads fail only once
 * shutdown starts; the cluster also rejects a read out of redirections on a lost node.
 */
const REDIS_CONNECTION_LOST_MESSAGES: ReadonlySet<string> = new Set([
  "Connection is closed.",
  "Command timed out",
  "Stream isn't writeable and enableOfflineQueue options is false",
  "None of startup nodes is available",
  "Cluster isn't ready and enableOfflineQueue options is false",
]);
const REDIS_CONNECTION_LOST_ERRORS: ReadonlySet<string> = new Set(["MaxRetriesPerRequestError"]);

/** The cluster client's refusal once redirections run out; the last node's error follows. */
const REDIS_CLUSTER_REDIRECTIONS_PREFIX = "Too many Cluster redirections. Last error: ";

/**
 * A cluster reply seen during failover or resharding. A misconfigured MOVED loop looks the same
 * and is accepted as passing too: refusing a routine failover hard is the worse mistake.
 */
const PASSING_CLUSTER_REPLY = /^(ReplyError: )?(CLUSTERDOWN|TRYAGAIN|MOVED|ASK)\b/;

/** How far down `cause` a lost connection is looked for under a wrapping error. */
const CAUSE_DEPTH = 3;

type ConnectionFields = Readonly<{
  code?: unknown;
  errorCode?: unknown;
  statusCode?: unknown;
  status?: unknown;
}>;

const CONNECTION_LOST_SIGNS: readonly ((error: Error) => boolean)[] = [
  (error) => isOneOf({ value: (error as ConnectionFields).code, set: DROPPED_CONNECTION_CODES }),
  (error) => {
    const { code, errorCode } = error as ConnectionFields;
    return [code, errorCode].some((value) => isOneOf({ value, set: DATABASE_UNREACHABLE_CODES }));
  },
  (error) => {
    const { statusCode, status } = error as ConnectionFields;
    const httpStatus = statusCode ?? status;
    return typeof httpStatus === "number" && NO_UPSTREAM_STATUSES.has(httpStatus);
  },
  (error) => error.message === DRIVER_TIMEOUT_MESSAGE,
  (error) => REDIS_CONNECTION_LOST_MESSAGES.has(error.message),
  (error) => REDIS_CONNECTION_LOST_ERRORS.has(error.name),
  (error) => isPassingRedirectionLimit({ message: error.message }),
];

/**
 * Whether a read failed for a reason a retry can clear: a lost connection to ClickHouse, Redis
 * or the database, a proxy's 502 or 503, a timeout, an unreachable server, a store outage, or a
 * refusal marked retryable. Anything else, such as a missing route variable, lasts until fixed.
 */
export function isPassingReadFailure(error: unknown): boolean {
  if (isUnreachableServerRefusal(error)) return true;
  if (HandledError.isHandled(error)) {
    return error.retryable || PASSING_HANDLED_CODES.has(error.code);
  }
  return isDroppedConnection(error);
}

/** The error, or one of its causes, says the connection was lost. */
function isDroppedConnection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth <= CAUSE_DEPTH && current instanceof Error; depth += 1) {
    const candidate: Error = current;
    if (CONNECTION_LOST_SIGNS.some((sign) => sign(candidate))) return true;
    current = candidate.cause;
  }
  return false;
}

/** Redirections ran out on a lost node or a cluster that is down, judged by its last error. */
function isPassingRedirectionLimit({ message }: { message: string }): boolean {
  if (!message.startsWith(REDIS_CLUSTER_REDIRECTIONS_PREFIX)) return false;
  const lastError = message.slice(REDIS_CLUSTER_REDIRECTIONS_PREFIX.length);
  const namesLostConnection = [...DROPPED_CONNECTION_CODES, "Connection is closed."].some((sign) =>
    lastError.includes(sign),
  );
  return namesLostConnection || PASSING_CLUSTER_REPLY.test(lastError);
}

function isOneOf({ value, set }: { value: unknown; set: ReadonlySet<string> }): boolean {
  return typeof value === "string" && set.has(value);
}
