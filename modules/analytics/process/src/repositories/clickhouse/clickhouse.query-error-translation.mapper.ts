import {
  ClickHouseUnavailableError,
  QueryMemoryExceededError,
  QueryScanLimitExceededError,
  QueryTimeoutError,
} from "@langwatch/analytics-contract";
import { nowInstant } from "@langwatch/time";

import { LWQL_KEY_MAP_INCOMPLETE } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { DROPPED_CONNECTION_CODES } from "../../rules/lwql-passing-failure.rules.ts";

/** Anything thrown, as an `Error`, so a thrown string never reaches a log as `undefined`. */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * One ClickHouse server error, by both forms it can arrive in: `@clickhouse/client`'s
 * `code`/`type` properties, or raw HTTP text's `Code: <n>.` prefix. The message itself is
 * never searched — it echoes the query, so a caller could pick its own code by name.
 */
interface ServerError {
  /** The numeric code, as a string — how the driver exposes it. */
  readonly code: string;
  /** The symbolic name, which is both the `type` property and a message token. */
  readonly name: string;
}

const MEMORY_LIMIT_EXCEEDED: ServerError = {
  code: "241",
  name: "MEMORY_LIMIT_EXCEEDED",
};

/**
 * The server-side query-timeout code. Matched by name rather than a bare
 * /timeout/i, which would also catch socket-level timeouts — those are
 * connection problems and belong to `ClickHouseUnavailableError`.
 */
const TIMEOUT_EXCEEDED: ServerError = {
  code: "159",
  name: "TIMEOUT_EXCEEDED",
};

// Measured against 25.10.2.65: `max_rows_to_read` raises 158 and
// `max_bytes_to_read` raises 307, both only because `read_overflow_mode =
// 'throw'` refuses to hand back a partial result.
const TOO_MANY_ROWS: ServerError = { code: "158", name: "TOO_MANY_ROWS" };
const TOO_MANY_BYTES: ServerError = { code: "307", name: "TOO_MANY_BYTES" };

// `max_result_rows` / `max_result_bytes` under `result_overflow_mode = 'throw'` — the
// *output* ceiling, distinct from the read ceilings above. Both settings raise this code.
const TOO_MANY_ROWS_OR_BYTES: ServerError = { code: "396", name: "TOO_MANY_ROWS_OR_BYTES" };

// `max_concurrent_queries_for_user` (and the server-wide ceiling): the statement was
// refused before it ran, so nothing about the query itself is at fault.
const TOO_MANY_SIMULTANEOUS_QUERIES: ServerError = {
  code: "202",
  name: "TOO_MANY_SIMULTANEOUS_QUERIES",
};

// A PostgreSQL-engine table could not get a connection: its pool was exhausted past the wait, or
// PostgreSQL refused one. Raised before the statement read a row, so a retry is safe.
const POSTGRESQL_CONNECTION_FAILURE: ServerError = {
  code: "614",
  name: "POSTGRESQL_CONNECTION_FAILURE",
};

/**
 * ClickHouse's whole text for a read PostgreSQL cancelled at its statement timeout: no code for the
 * client to find. Anchored at both ends, as another error may echo the words but not end on them.
 * PostgreSQL translates the words, so a server in another language stays an unknown error.
 */
const POSTGRES_STATEMENT_TIMEOUT_MESSAGE =
  /^std::exception\. Code: 1001, type: pqxx::sql_error, e\.what\(\) = (?:Failure during '[\s\S]*': )?ERROR:\s+canceling statement due to statement timeout\s*(?:\(version [^\n']*\)\s*)?$/;

/**
 * The same timeout with the CONTEXT block PostgreSQL may add, whose text is open-ended. So the
 * start alone decides: only a bracketed step, never a quoted query, may come before the words.
 */
const POSTGRES_STATEMENT_TIMEOUT_WITH_CONTEXT =
  /^std::exception\. Code: 1001, type: pqxx::sql_error, e\.what\(\) = (?:Failure during '\[[^'\]]*\]': )?ERROR: {2}canceling statement due to statement timeout\nCONTEXT: /;

const UNKNOWN_FUNCTION: ServerError = { code: "46", name: "UNKNOWN_FUNCTION" };

// The three server-error shapes are grouped deliberately: the two predicates below split
// "object doesn't exist" (UNKNOWN_TABLE/UNKNOWN_DATABASE) from "grants incomplete"
// (ACCESS_DENIED), matching the two distinct customer-facing errors
// (`LangWatchQLUnavailableError` vs `LangWatchQLProvisioningIncompleteError`).

/**
 * A name in the query that resolves to no column. Kept apart from the three below,
 * which describe the deployment — this one describes the SQL, which only the caller
 * who wrote it can act on.
 */
const UNKNOWN_IDENTIFIER: ServerError = {
  code: "47",
  name: "UNKNOWN_IDENTIFIER",
};

/**
 * Refusals that say the statement itself is malformed or mis-typed, as written. Each is
 * the caller's SQL to fix; none describes the deployment. Names and numbers are from
 * ClickHouse's `ErrorCodes.cpp`.
 */
const INVALID_QUERY_ERRORS: readonly ServerError[] = [
  { code: "6", name: "CANNOT_PARSE_TEXT" },
  { code: "10", name: "NOT_FOUND_COLUMN_IN_BLOCK" },
  { code: "27", name: "CANNOT_PARSE_INPUT_ASSERTION_FAILED" },
  { code: "36", name: "BAD_ARGUMENTS" },
  { code: "42", name: "NUMBER_OF_ARGUMENTS_DOESNT_MATCH" },
  { code: "43", name: "ILLEGAL_TYPE_OF_ARGUMENT" },
  { code: "44", name: "ILLEGAL_COLUMN" },
  { code: "53", name: "TYPE_MISMATCH" },
  { code: "62", name: "SYNTAX_ERROR" },
  { code: "70", name: "CANNOT_CONVERT_TYPE" },
  { code: "184", name: "ILLEGAL_AGGREGATION" },
  { code: "215", name: "NOT_AN_AGGREGATE" },
  { code: "352", name: "AMBIGUOUS_COLUMN_NAME" },
  { code: "386", name: "NO_COMMON_TYPE" },
];

/** What `throwIf` raises; only the key-map check calls it, as the validator refuses a caller's. */
const FUNCTION_THROW_IF_VALUE_IS_NON_ZERO: ServerError = {
  code: "395",
  name: "FUNCTION_THROW_IF_VALUE_IS_NON_ZERO",
};

/** The check's message where ClickHouse puts a `throwIf` message: first, never in echoed text. */
const KEY_MAP_INCOMPLETE_MESSAGE = new RegExp(
  `^(?:Code:\\s*395\\.\\s*(?:DB::)?Exception:\\s*)?${LWQL_KEY_MAP_INCOMPLETE}\\b`,
);

/** A bound value that does not parse as its placeholder's declared type: the caller's input. */
const BAD_QUERY_PARAMETER: ServerError = { code: "457", name: "BAD_QUERY_PARAMETER" };

const UNKNOWN_TABLE: ServerError = { code: "60", name: "UNKNOWN_TABLE" };
const UNKNOWN_DATABASE: ServerError = { code: "81", name: "UNKNOWN_DATABASE" };
const ACCESS_DENIED: ServerError = { code: "497", name: "ACCESS_DENIED" };
const AUTHENTICATION_FAILED: ServerError = { code: "516", name: "AUTHENTICATION_FAILED" };
const UNKNOWN_USER: ServerError = { code: "192", name: "UNKNOWN_USER" };

/**
 * Whether `error` matches any of `variants`, by driver `code`/`type` properties or
 * the anchored `Code: <n>.` prefix. The symbolic name is never searched for in the
 * message — it echoes the query, so a caller could otherwise pick its own error code.
 */
function errorCodeOf(error: object): string {
  const code: unknown = "code" in error ? error.code : void 0;
  return typeof code === "string" || typeof code === "number" ? String(code) : "";
}

function raisedServerError({
  error,
  variants,
}: {
  error: Error;
  variants: readonly ServerError[];
}): boolean {
  const type = (error as { type?: string }).type;
  const code = errorCodeOf(error);
  const messageCode = /^Code:\s*(\d+)/.exec(error.message)?.[1] ?? "";
  return variants.some(
    (variant) =>
      code === variant.code ||
      type === variant.name ||
      (messageCode !== "" && messageCode === variant.code),
  );
}

/**
 * True when the object doesn't exist — UNKNOWN_TABLE (60) or UNKNOWN_DATABASE (81). Not
 * mapped in {@link translateClickHouseQueryError}: a bug on our own connection (ADR-045).
 * Exported for the LangWatchQL executor: means never-provisioned, not access-denied.
 */
export function isClickHouseObjectMissingError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({
    error,
    variants: [UNKNOWN_TABLE, UNKNOWN_DATABASE],
  });
}

/**
 * True when a name resolves to no column (UNKNOWN_IDENTIFIER, 47). Not mapped in {@link
 * translateClickHouseQueryError} — on our own connection this is a bug (ADR-045); exported
 * for the LangWatchQL executor, where the name is the customer's own.
 */
export function isClickHouseUnknownIdentifierError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [UNKNOWN_IDENTIFIER] });
}

/**
 * True when the server refused the statement as written (see `INVALID_QUERY_ERRORS`). Not
 * mapped in {@link translateClickHouseQueryError}: on our own connection it is a bug (ADR-045).
 * Exported for the LangWatchQL executor; check it after the deployment-describing predicates.
 */
export function isClickHouseInvalidQueryError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: INVALID_QUERY_ERRORS });
}

/**
 * True when the finished result exceeded `max_result_rows` / `max_result_bytes`
 * (TOO_MANY_ROWS_OR_BYTES, 396). Not mapped in {@link translateClickHouseQueryError}: only the
 * LangWatchQL profile pins those settings, so only its executor can raise it.
 */
export function isClickHouseResultTooLargeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [TOO_MANY_ROWS_OR_BYTES] });
}

/**
 * True when a PostgreSQL-engine table gave no connection (POSTGRESQL_CONNECTION_FAILURE, 614).
 * Not mapped in {@link translateClickHouseQueryError}: only LangWatchQL reads such tables.
 */
export function isClickHousePostgresConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [POSTGRESQL_CONNECTION_FAILURE] });
}

/** PostgreSQL's words for a role at its CONNECTION LIMIT; it translates them, as below. */
const POSTGRES_ROLE_LIMIT_MESSAGE = /FATAL:\s+too many connections for role /;

/**
 * True when PostgreSQL refused an engine table's connection because the login holds all it may.
 * Refused at once and before a row was read, so the same statement passes once others finish.
 */
export function isClickHousePostgresConnectionLimitError(error: unknown): boolean {
  return (
    error instanceof Error &&
    isClickHousePostgresConnectionError(error) &&
    POSTGRES_ROLE_LIMIT_MESSAGE.test(serverExceptionText(error.message))
  );
}

/**
 * The server's own exception text. Under `FORMAT JSON` a failed run's message can be the whole
 * response body, so it is parsed: a row or a query quoted in the body is never read as the error.
 */
function serverExceptionText(message: string): string {
  if (!message.trimStart().startsWith("{")) return message;
  try {
    const body: unknown = JSON.parse(message);
    const isObject = typeof body === "object" && body !== null;
    const exception: unknown = isObject && "exception" in body ? body.exception : undefined;
    return typeof exception === "string" ? exception : message;
  } catch {
    return message;
  }
}

/**
 * True when PostgreSQL cancelled an engine table's read at the reader role's statement timeout.
 * Not mapped in {@link translateClickHouseQueryError}: only LangWatchQL reads such tables.
 */
export function isClickHousePostgresStatementTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = serverExceptionText(error.message);
  return (
    POSTGRES_STATEMENT_TIMEOUT_MESSAGE.test(text) ||
    POSTGRES_STATEMENT_TIMEOUT_WITH_CONTEXT.test(text)
  );
}

/**
 * True when the identity already runs as many statements as it may
 * (TOO_MANY_SIMULTANEOUS_QUERIES, 202). Not mapped in {@link translateClickHouseQueryError}:
 * only the LangWatchQL profile pins a per-identity concurrency ceiling.
 */
export function isClickHouseTooManyQueriesError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [TOO_MANY_SIMULTANEOUS_QUERIES] });
}

/**
 * True when the query called a function the server lacks (UNKNOWN_FUNCTION, 46). Not mapped in
 * {@link translateClickHouseQueryError}: on our own connection it is a bug (ADR-045). Exported
 * for the LangWatchQL executor, where it means the projection UDFs are missing.
 */
export function isClickHouseUnknownFunctionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [UNKNOWN_FUNCTION] });
}

/**
 * A single identifier, as ClickHouse writes one: a leading letter or
 * underscore, then word characters, optionally qualified by a table alias.
 * Anything else is not something to hand back.
 */
const IDENTIFIER_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/**
 * ClickHouse's sentences for a name that resolved to nothing, in backtick (analyzer) or quote
 * form, unpaired since identifiers hold neither. A name passed to a function
 * (`arrayJoin(Labels)`) gets "Unknown expression or function identifier".
 */
const IDENTIFIER_PATTERNS: readonly RegExp[] = [
  /Unknown (?:expression or function |expression |table |column )?identifier [`'"]([^`'"]{1,128})[`'"]/,
  /Missing columns: [`'"]([^`'"]{1,128})[`'"]/,
];

/**
 * The identifier ClickHouse could not resolve, or `undefined` on a miss. This is the
 * only thing safely taken from the message — the rest would leak the query and the
 * deployment's shape. Fails closed twice: sentence form, then identifier shape.
 */
export function extractUnknownIdentifier(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  for (const pattern of IDENTIFIER_PATTERNS) {
    const candidate = pattern.exec(error.message)?.[1];
    if (candidate !== undefined && IDENTIFIER_SHAPE.test(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** ClickHouse's sentence for a `FROM name(...)` that is neither a table function nor a view. */
const TABLE_FUNCTION_PATTERN = /Unknown table function [`'"]?((?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*)/;

/**
 * The relation an UNKNOWN_FUNCTION (46) refusal names as an unknown table function, bare or
 * database-qualified, or `undefined` for any other refusal. Fails closed on identifier shape.
 */
export function extractUnknownTableFunction(error: unknown): string | undefined {
  if (!isClickHouseUnknownFunctionError(error) || !(error instanceof Error)) return undefined;
  const candidate = TABLE_FUNCTION_PATTERN.exec(error.message)?.[1];
  return candidate !== undefined && IDENTIFIER_SHAPE.test(candidate) ? candidate : undefined;
}

/** True when a bound parameter's value did not parse as its declared type (457). */
export function isClickHouseBadQueryParameterError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [BAD_QUERY_PARAMETER] });
}

const PARAMETER_PATTERN = /for query parameter '([^']{1,128})'/;

/** The placeholder's name from a 457 refusal, or `undefined`; fails closed on shape. */
export function extractBadQueryParameter(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const candidate = PARAMETER_PATTERN.exec(error.message)?.[1];
  return candidate !== undefined && IDENTIFIER_SHAPE.test(candidate) ? candidate : undefined;
}

/**
 * True when a pushed server's key-map check refused the run (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO,
 * 395, carrying `lwql_key_map_incomplete`). Not mapped in {@link translateClickHouseQueryError}:
 * only the LangWatchQL executor sends the check.
 */
export function isClickHouseKeyMapIncompleteError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    raisedServerError({ error, variants: [FUNCTION_THROW_IF_VALUE_IS_NON_ZERO] }) &&
    KEY_MAP_INCOMPLETE_MESSAGE.test(error.message)
  );
}

/**
 * True when the connecting identity can't read an object the query names — ACCESS_DENIED
 * (497). Distinct from {@link isClickHouseObjectMissingError}: the object exists but our
 * grants are incomplete — our fault, so the customer message must not blame their admin.
 */
export function isClickHouseObjectAccessDeniedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [ACCESS_DENIED] });
}

/**
 * True when the server does not know the connecting identity or its password —
 * AUTHENTICATION_FAILED (516) or UNKNOWN_USER (192).
 */
export function isClickHouseAuthenticationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return raisedServerError({ error, variants: [AUTHENTICATION_FAILED, UNKNOWN_USER] });
}

/**
 * Translates a raw ClickHouse driver error into a typed `HandledError`, after retries
 * are exhausted. The raw error is preserved in `reasons` so retry classifiers can still
 * unwrap the transient condition; anything unmapped degrades to "unknown" (ADR-045).
 */
export function translateClickHouseQueryError(error: unknown, durationMs: number): unknown {
  if (!(error instanceof Error)) return error;

  // When no code form is present the matchers simply do not fire and the
  // error degrades to "unknown", which is the documented safe outcome
  // (ADR-045). Matching rules live on `raisedServerError`.
  const raised = (...variants: ServerError[]): boolean => raisedServerError({ error, variants });

  if (raised(MEMORY_LIMIT_EXCEEDED)) {
    return new QueryMemoryExceededError({ reasons: [toError(error)] });
  }

  if (raised(TIMEOUT_EXCEEDED)) {
    return new QueryTimeoutError(durationMs, { reasons: [toError(error)] });
  }

  if (raised(TOO_MANY_ROWS, TOO_MANY_BYTES)) {
    return new QueryScanLimitExceededError({ reasons: [toError(error)] });
  }

  if (isClickHouseConnectionError(error)) {
    return new ClickHouseUnavailableError({ reasons: [toError(error)] });
  }

  return error;
}

/** True when the server never answered: a connection-level errno, or a proxy's 502 or 503. */
export function isClickHouseConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status =
    (error as { statusCode?: number }).statusCode ?? (error as { status?: number }).status;
  return DROPPED_CONNECTION_CODES.has(errorCodeOf(error)) || status === 502 || status === 503;
}

/**
 * True for `@clickhouse/client`'s own request timeout, which carries no code: it throws
 * `new Error("Timeout error.")` (dist/connection/socket_pool.js:537 in 1.23.0). Only a caller
 * that knows the server is a remote link reads it as unreachable; a slow statement looks alike.
 */
export function isClickHouseRequestTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === "Timeout error." && errorCodeOf(error) === "";
}

/** Runs a ClickHouse read and rethrows its failure translated, timed from the call (ADR-045). */
export async function translatingQueryFailures<T>(read: () => Promise<T>): Promise<T> {
  const startedAt = nowInstant().epochMilliseconds;
  try {
    return await read();
  } catch (error) {
    throw translateClickHouseQueryError(error, nowInstant().epochMilliseconds - startedAt);
  }
}
