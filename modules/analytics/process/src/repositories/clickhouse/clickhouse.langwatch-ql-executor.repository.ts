/**
 * The LangWatchQL executor over a real ClickHouse endpoint.
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import {
  ClickHouseUnavailableError,
  LangWatchQLAppFunctionUnavailableError,
  LangWatchQLBusyError,
  LangWatchQLInvalidQueryError,
  LangWatchQLParameterInvalidError,
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLResultTooLargeError,
  LangWatchQLSourceUnavailableError,
  LangWatchQLUnavailableError,
  LangWatchQLUnknownIdentifierError,
  QueryTimeoutError,
} from "@langwatch/analytics-contract";
import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  LWQL_MAX_RESULT_BYTES,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import { nowInstant } from "@langwatch/time";

import { lwqlAppFunctionNames } from "../../features/app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import { bindLangWatchQLInstantParameters } from "../../rules/langwatch-ql-instant-parameters.rules.ts";
import {
  checkCallerKeyMapGuardParameter,
  withoutTenantCapability,
  withTenantCapability,
} from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { isFlooredViewName } from "../../rules/lwql-dedup-floor.rules.ts";
import { isTraceIdsViewName } from "../../rules/lwql-dedup-trace-ids.rules.ts";
import { isWindowedViewName } from "../../rules/lwql-dedup-window.rules.ts";
import {
  type LangWatchQLConnection,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
  type LangWatchQLTarget,
} from "../langwatch-ql-executor.repository.ts";
import {
  extractBadQueryParameter,
  isClickHouseAuthenticationError,
  isClickHouseBadQueryParameterError,
  isClickHouseConnectionError,
  isClickHouseInvalidQueryError,
  isClickHouseKeyMapIncompleteError,
  isClickHouseObjectAccessDeniedError,
  isClickHouseObjectMissingError,
  isClickHousePostgresConnectionError,
  isClickHousePostgresConnectionLimitError,
  isClickHousePostgresStatementTimeoutError,
  isClickHouseRequestTimeout,
  isClickHouseResultTooLargeError,
  isClickHouseTooManyQueriesError,
  isClickHouseUnknownFunctionError,
  isClickHouseUnknownIdentifierError,
  translateClickHouseQueryError,
  extractUnknownIdentifier,
  extractUnknownTableFunction,
  toError,
} from "./clickhouse.query-error-translation.mapper.ts";

/** How long the driver waits on a LangWatchQL query, in milliseconds: the cap, plus slack. */
export const LWQL_REQUEST_TIMEOUT_MS =
  (DEFAULT_LWQL_RESOURCE_LIMITS.maxExecutionTimeSeconds + 5) * 1000;

/**
 * Sockets this process may hold open against the LangWatchQL endpoint at once.
 */
const LWQL_MAX_OPEN_CONNECTIONS = 10;

/**
 * How long a statement refused by PostgreSQL's connection limit is sent again: pauses that double
 * from the first to the longest, each cut by up to half so refused statements do not return as one.
 */
export const LWQL_CONNECTION_LIMIT_RETRY = {
  attempts: 8,
  totalMs: 6_000,
  firstPauseMs: 200,
  longestPauseMs: 1_200,
} as const;

function pauseBefore({ attempt }: { attempt: number }): number {
  const { firstPauseMs, longestPauseMs } = LWQL_CONNECTION_LIMIT_RETRY;
  const pause = Math.min(longestPauseMs, firstPauseMs * 2 ** (attempt - 1));
  return Math.round(pause * (0.5 + Math.random() / 2));
}

/**
 * Sends the statement, and again while PostgreSQL's connection limit alone refuses it. No other
 * failure is retried: a pool that gave no connection has already waited (analytics ADR-008).
 */
async function sentWithinConnectionLimit<T>({
  send,
  sleep,
}: {
  send: () => Promise<T>;
  sleep: (ms: number) => Promise<void>;
}): Promise<T> {
  const { attempts, totalMs } = LWQL_CONNECTION_LIMIT_RETRY;
  const startedAt = nowInstant().epochMilliseconds;
  const hasTimeFor = (ms: number) => nowInstant().epochMilliseconds - startedAt + ms <= totalMs;
  for (let attempt = 1; attempt < attempts; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (!isClickHousePostgresConnectionLimitError(error)) throw error;
      const pause = pauseBefore({ attempt });
      if (!hasTimeFor(pause)) throw error;
      await sleep(pause);
      if (!hasTimeFor(0)) throw error;
    }
  }
  return send();
}

/**
 * A copy of the driver's error with the capability taken out of its message, stack and text
 * fields, keeping its code, type, status and cause: ClickHouse quotes the failing statement back,
 * so no refusal's reasons, and no log of them, may hold the original. The driver's is untouched.
 */
function withoutCapability({ error, capability }: { error: unknown; capability: string }): unknown {
  if (!(error instanceof Error) || capability === "") return error;
  const scrub = (text: string) => withoutTenantCapability({ text, capability });
  const scrubbed = new Error(scrub(error.message), { cause: error.cause });
  scrubbed.name = error.name;
  if (error.stack !== undefined) scrubbed.stack = scrub(error.stack);
  const fields = Object.entries(error).map(([key, value]) => [
    key,
    typeof value === "string" ? scrub(value) : value,
  ]);
  return Object.assign(scrubbed, Object.fromEntries(fields));
}

/** ClickHouse reports elapsed time in seconds; the response speaks milliseconds. */
function elapsedMs(elapsedSeconds: number | undefined): number {
  return Math.round((elapsedSeconds ?? 0) * 1000);
}

function namesAnAppFunction(sql: string): boolean {
  return lwqlAppFunctionNames().some((name) => new RegExp(`\\b${name}\\s*\\(`, "i").test(sql));
}

/**
 * On an organization's own ClickHouse, an unknown identity or a missing LangWatchQL object means
 * nobody provisioned it there yet: that organization's gap, not the deployment's.
 */
function isPrivateTargetNotSetUp(error: unknown): boolean {
  return isClickHouseAuthenticationError(error) || isClickHouseObjectMissingError(error);
}

/**
 * The refusal names, as an unknown table function, a view's twin the statement
 * reads. Matched on the twin's own name: the rewrite keeps the caller's quoting of the database.
 */
function namesMissingTwin({ error, sql }: { error: unknown; sql: string }): boolean {
  const twin = extractUnknownTableFunction(error)?.split(".").at(-1);
  const isTwin =
    twin !== undefined &&
    (isFlooredViewName(twin) || isTraceIdsViewName(twin) || isWindowedViewName(twin));
  return isTwin && sql.includes(`${twin}(`);
}

/** Message A of plan §2.5: no URL, user, password or hash (api.feature's private refusals). */
const KEY_MAP_INCOMPLETE =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover " +
  "every project in the query, or holds a row that conflicts with it. If this persists, contact " +
  "LangWatch support.";

const PUSHED_SERVER_UNREACHABLE =
  "LangWatchQL cannot reach this organization's ClickHouse right now. Try again shortly.";

/** What a failed governed run is reported as. */
function refusalFor({
  error,
  durationMs,
  sql,
  target,
  checksKeyMap,
}: {
  error: unknown;
  durationMs: number;
  sql: string;
  target: LangWatchQLTarget;
  checksKeyMap: boolean;
}): unknown {
  // First: a pushed server's key map not covering the run is never answered, empty or otherwise.
  // Retryable: the check raises this one error for a missing row and a conflicting one alike. A
  // missing row lands with the next push; an unmarked conflict reads as passing until that push
  // marks it, after which the gate refuses it as lasting before any SQL.
  if (isClickHouseKeyMapIncompleteError(error)) {
    return new LangWatchQLUnavailableError({
      message: KEY_MAP_INCOMPLETE,
      retryable: true,
      reasons: [toError(error)],
    });
  }

  // A pushed server that does not answer is the organisation's link, not our datastore. The
  // reason stays a ClickHouseUnavailableError, so the probe reads it as undecided, not a gap.
  // The driver's own request timeout counts here only: over a link it means the link is down.
  if (checksKeyMap && (isClickHouseConnectionError(error) || isClickHouseRequestTimeout(error))) {
    return new LangWatchQLUnavailableError({
      message: PUSHED_SERVER_UNREACHABLE,
      retryable: true,
      reasons: [new ClickHouseUnavailableError({ reasons: [toError(error)] })],
    });
  }

  return statementRefusalFor({ error, durationMs, sql, target });
}

/** What a failed run is reported as once neither pushed-server refusal applies. */
function statementRefusalFor({
  error,
  durationMs,
  sql,
  target,
}: {
  error: unknown;
  durationMs: number;
  sql: string;
  target: LangWatchQLTarget;
}): unknown {
  if (target === "private" && isPrivateTargetNotSetUp(error)) {
    return new LangWatchQLUnavailableError({
      message: "LangWatchQL is not set up on this organization's ClickHouse yet.",
      reasons: [toError(error)],
    });
  }

  if (isClickHouseObjectMissingError(error)) {
    return new LangWatchQLUnavailableError({ reasons: [toError(error)] });
  }

  if (isClickHouseObjectAccessDeniedError(error)) {
    return new LangWatchQLProvisioningIncompleteError({ reasons: [toError(error)] });
  }

  if (isClickHouseUnknownIdentifierError(error)) {
    return new LangWatchQLUnknownIdentifierError({
      identifier: extractUnknownIdentifier(error),
      reasons: [toError(error)],
    });
  }

  if (isClickHouseBadQueryParameterError(error)) {
    return new LangWatchQLParameterInvalidError({
      parameter: extractBadQueryParameter(error),
      reasons: [toError(error)],
    });
  }

  // The profile's `max_result_rows` / `max_result_bytes` backstop fired: a bound-parameter
  // LIMIT the static validator cannot read still cannot outrun the row cap.
  if (isClickHouseResultTooLargeError(error)) {
    return new LangWatchQLResultTooLargeError(LWQL_MAX_RESULT_BYTES, { reasons: [toError(error)] });
  }

  // The shared identity is at its concurrency ceiling, or PostgreSQL's login at its connection
  // limit: refused before running, and worth the caller's retry rather than an unknown 500.
  if (isClickHouseTooManyQueriesError(error) || isClickHousePostgresConnectionLimitError(error)) {
    return new LangWatchQLBusyError({ reasons: [toError(error)] });
  }

  // An engine table gave no connection before the statement read a row: retry, not unknown.
  if (isClickHousePostgresConnectionError(error)) {
    return new LangWatchQLSourceUnavailableError({ reasons: [toError(error)] });
  }

  // PostgreSQL cancelled an engine table's read: the query ran too long, as ClickHouse's own 159.
  // Named as the one that stopped it, so the advice is for its read and not a ClickHouse one's.
  if (isClickHousePostgresStatementTimeoutError(error)) {
    return new QueryTimeoutError(durationMs, {
      stoppedBy: "postgresql",
      reasons: [toError(error)],
    });
  }

  // A twin not provisioned yet is read as a table function the server lacks: the
  // deployment is missing an object, as code 60 says for a plain view, so the floor falls back.
  if (namesMissingTwin({ error, sql })) {
    return new LangWatchQLUnavailableError({ reasons: [toError(error)] });
  }

  // An unknown function in a statement that calls one of ours cannot be the
  // caller's: the catalog is what the provisioning DDL is generated from, so
  // the server is missing the projection UDFs this API declares. A statement
  // calling none falls through — there the name is a native function this
  // server is too old for, which "extraction functions unavailable" misnames.
  if (namesAnAppFunction(sql) && isClickHouseUnknownFunctionError(error)) {
    return new LangWatchQLAppFunctionUnavailableError({ reasons: [toError(error)] });
  }

  // Last of the specific checks: a code here is a fault in the caller's SQL that the static
  // validator could not see, so it is theirs to fix rather than an unknown 500.
  if (isClickHouseInvalidQueryError(error)) {
    return new LangWatchQLInvalidQueryError({ reasons: [toError(error)] });
  }

  return translateClickHouseQueryError(error, durationMs);
}

/** An executor that runs LangWatchQL as the restricted identity. */
export class ClickHouseLangWatchQLExecutorRepository extends LangWatchQLExecutorRepository {
  static create({
    connection,
    target = "shared",
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    connection: LangWatchQLConnection;
    target?: LangWatchQLTarget;
    sleep?: (ms: number) => Promise<void>;
  }): ClickHouseLangWatchQLExecutorRepository {
    return new ClickHouseLangWatchQLExecutorRepository(connection, target, {
      sleep,
      client: createClient({
        url: connection.url,
        username: connection.username,
        password: connection.password,
        database: connection.database,
        request_timeout: LWQL_REQUEST_TIMEOUT_MS,
        max_open_connections: LWQL_MAX_OPEN_CONNECTIONS,
        // The driver's own logger prints a failed statement's server text, capability included;
        // a refusal reaches the app only through the scrubbed error.
        log: { level: ClickHouseLogLevel.OFF },
      }),
    });
  }

  private constructor(
    private readonly connection: LangWatchQLConnection,
    override readonly target: LangWatchQLTarget,
    private readonly io: Readonly<{
      client: ClickHouseClient;
      sleep: (ms: number) => Promise<void>;
    }>,
  ) {
    super();
  }

  async execute({
    sql,
    parameters,
    tenantCapability,
    projectIds,
    keyMapGuard,
  }: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    const guardCheck = keyMapGuard
      ? checkCallerKeyMapGuardParameter({ sql, parameters })
      : ({ kind: "clean" } as const);
    if (guardCheck.kind === "claims") {
      throw new LangWatchQLInvalidQueryError({
        reasons: [
          new Error(`Parameter ${guardCheck.name} is reserved for LangWatchQL's key-map check`),
        ],
      });
    }
    const { sql: statement, parameters: checkParameters } = withTenantCapability({
      sql,
      setting: this.connection.tenantSetting,
      capability: tenantCapability,
      projectIds,
      ...(keyMapGuard
        ? {
            keyMapGuard: {
              database: this.connection.database,
              projectIds: keyMapGuard.projectIds,
            },
          }
        : {}),
    });
    // A caller's guard name is refused above; the check's own values still win as a backstop.
    const bound = parameters || keyMapGuard ? { ...parameters, ...checkParameters } : undefined;
    const startedAt = nowInstant().epochMilliseconds;

    try {
      const resultSet = await sentWithinConnectionLimit({
        sleep: this.io.sleep,
        send: () =>
          this.io.client.query({
            // The statement the service handed down, the capability's clause and any key-map
            // check; the driver adds only the `FORMAT` it reads the response in.
            query: statement,
            format: "JSON",
            query_params: bound
              ? { ...bindLangWatchQLInstantParameters({ sql: statement, parameters: bound }) }
              : undefined,
          }),
      });
      const response = await resultSet.json<Record<string, unknown>>();
      const rows = response.data;

      return {
        columns: response.meta ?? [],
        rows,
        statistics: {
          elapsedMs: elapsedMs(response.statistics?.elapsed),
          rowsRead: response.statistics?.rows_read ?? 0,
          bytesRead: response.statistics?.bytes_read ?? 0,
          rowsReturned: rows.length,
        },
      };
    } catch (error) {
      throw refusalFor({
        error: withoutCapability({ error, capability: tenantCapability }),
        durationMs: nowInstant().epochMilliseconds - startedAt,
        sql,
        target: this.target,
        checksKeyMap: keyMapGuard !== undefined,
      });
    }
  }

  override async close(): Promise<void> {
    await this.io.client.close();
  }
}
