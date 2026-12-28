/**
 * The routing {@link QueryDriver}: sends one statement to the server its
 * tenant or explicit organisation belongs on, whether or not it skipped the
 * tenant check. Statements naming neither route to the shared instance.
 */
import { type AbortSignalLike, AcquireAbortedError } from "@langwatch/limiter";
import { nowEpochMs, nowInstant } from "@langwatch/time";

import type { ClickHouseCloseableClient, ClickHouseConnection } from "./connection.ts";
import {
  FINAL_PRUNING_ASK_AGAIN_MS,
  FINAL_PRUNING_QUERY,
  FINAL_PRUNING_SETTING,
  FINAL_PRUNING_SETTINGS,
  isUnknownSettingRefusal,
  opensEveryPartition,
  readsFinal,
} from "./finalPruning.ts";
import type { InsertRequest, QueryDriver, QueryRequest, QueryResult } from "./query.ts";
import { namesAutoQuorum, REPLICA_COUNT_QUERY, withinQuorum } from "./quorum.ts";
import { inbandExceptionOf } from "./statementShape.ts";
import { isThreadCapRefusal, THREAD_CAP_QUERY, threadCapOf, withinThreadCap } from "./threadCap.ts";
import { wellFormedRows } from "./wellFormedRows.ts";

/**
 * Anything a routed connection can run a statement against. Method shorthand
 * on purpose: it compares bivariantly, so the real driver client — whose
 * params are narrower than `unknown` — satisfies it structurally.
 */
export interface RoutableStatementClient extends ClickHouseCloseableClient {
  insert(params: unknown): Promise<unknown>;
  command(params: unknown): Promise<unknown>;
  query(params: unknown): Promise<{
    json(): Promise<unknown>;
    stream<Row>(): AsyncIterable<readonly { json<Value = Row>(): Value }[]>;
  }>;
}

/** What a statement names its route by. */
export type StatementRouteKey = Pick<QueryRequest, "tenantId" | "organizationId" | "tenantIds">;

/**
 * The one order a statement's route is chosen in: a declared tenant set, then an explicit
 * organisation, then the shared instance for no tenant, else its tenant. The driver picks its
 * server by it and the client picks the statement bound by it, so the two never disagree.
 */
export function byStatementRoute<Result>({
  request,
  tenantSet,
  organization,
  shared,
  tenant,
}: {
  request: StatementRouteKey;
  tenantSet: (input: {
    tenantId: string;
    tenantIds: readonly string[];
    organizationId: string | undefined;
  }) => Result;
  organization: (organizationId: string) => Result;
  shared: () => Result;
  tenant: (tenantId: string) => Result;
}): Result {
  if (request.tenantIds !== undefined) {
    return tenantSet({
      tenantId: request.tenantId,
      tenantIds: request.tenantIds,
      organizationId: request.organizationId,
    });
  }
  if (request.organizationId !== undefined) return organization(request.organizationId);
  return request.tenantId === "" ? shared() : tenant(request.tenantId);
}

function serverFor<Client extends RoutableStatementClient>(
  connection: ClickHouseConnection<Client>,
  request: StatementRouteKey,
): Promise<Client> {
  return byStatementRoute<Promise<Client>>({
    request,
    tenantSet: (tenantSet) => connection.resolveTenantSet(tenantSet),
    organization: (organizationId) =>
      Promise.resolve(connection.resolveOrganization(organizationId)),
    shared: () => Promise.resolve(connection.shared()),
    tenant: (tenantId) => connection.resolve(tenantId),
  });
}

/** Whether an insert's `async_insert` turns async off: the one rule both insert paths use. */
export function turnsAsyncInsertOff(value: unknown): boolean {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    return false;
  }
  const text = String(value).trim().toLowerCase();
  return text === "0" || text === "false";
}

export const VIEW_DEDUP = { deduplicate_blocks_in_dependent_materialized_views: 1 } as const;

/**
 * Only a statement that turns `async_insert` off keeps its view blocks with its dedup: a server
 * profile may make any other insert async, and ClickHouse refuses this setting there (Code 344).
 */
export function insertSettings(
  settings: Record<string, string | number> | undefined,
): Record<string, string | number> {
  if (!turnsAsyncInsertOff(settings?.async_insert)) return { ...settings };
  return { ...VIEW_DEDUP, ...settings };
}

function insertParams(request: InsertRequest): Record<string, unknown> {
  return {
    table: request.table,
    values: wellFormedRows(request.rows),
    ...(request.columns === undefined ? {} : { columns: [...request.columns] }),
    format: "JSONEachRow",
    clickhouse_settings: insertSettings(request.settings),
    ...(request.writeRole === undefined ? {} : { role: request.writeRole }),
  };
}

function queryParams(request: QueryRequest): Record<string, unknown> {
  const params: Record<string, unknown> = {
    query: request.sql,
  };

  if (request.params !== undefined) {
    params.query_params = request.params;
  }

  if (request.settings !== undefined) {
    params.clickhouse_settings = request.settings;
  }

  if (request.signal !== undefined) {
    params.abort_signal = request.signal;
  }

  if (request.writeRole !== undefined) {
    params.role = request.writeRole;
  }

  return params;
}

/**
 * ClickHouse cancels a query whose client went away only when the query is read-only, and a POST
 * is read-only only under `readonly` 1 or 2. Every routed read carries both, so a read the app
 * abandons stops on the server (ADR-197).
 */
export const CANCELLED_ON_CLIENT_CLOSE = {
  readonly: "2",
  cancel_http_readonly_queries_on_client_close: "1",
} as const;

/** A read's settings: the caller's, read-only and cancelled on client close, whatever it set. */
export function readSettings(
  settings: Record<string, string | number> | undefined,
): Record<string, string | number> {
  return { ...settings, ...CANCELLED_ON_CLIENT_CLOSE };
}

/** One read, sent with the cancellation settings over the caller's own. */
function sendRead<Client extends RoutableStatementClient>(
  vendor: Client,
  request: QueryRequest,
): ReturnType<RoutableStatementClient["query"]> {
  return vendor.query({
    ...queryParams(request),
    clickhouse_settings: readSettings(request.settings),
    format: "JSONEachRow",
  });
}

/**
 * A server before 25.11 that fails after its 200 writes the failure as a last `{"exception"}`
 * row, which the vendor client hands over as data; read it as the failure it is, with the
 * server's code, as VendorClientResilience does (specs/clickhouse/single-client-access.feature).
 */
function refuseInbandException(rows: readonly unknown[]): void {
  const exception = inbandExceptionOf(rows[rows.length - 1]);
  if (exception === undefined) return;
  const error = new Error(exception);
  const code = /Code:\s*(\d+)/.exec(exception)?.[1];
  if (code) Object.assign(error, { code });
  throw error;
}

/** UNKNOWN_TABLE (60) and NO_SUCH_COLUMN_IN_TABLE (16): a target whose migrations are behind. */
const SCHEMA_BEHIND_TYPES: readonly unknown[] = ["UNKNOWN_TABLE", "NO_SUCH_COLUMN_IN_TABLE"];
const SCHEMA_BEHIND_CODES: readonly unknown[] = ["60", "16", 60, 16];

/**
 * A schema-behind failure from a private target, named by its organisation, so the boundary
 * answers upgrade_in_progress while that target catches up (T7-F18). Keeps the code and cause.
 */
export class PrivateTargetSchemaError extends Error {
  readonly privateTarget: string;
  readonly code: unknown;
  readonly type: unknown;

  constructor({ privateTarget, cause }: { privateTarget: string; cause: Error }) {
    super(cause.message, { cause });
    this.name = "PrivateTargetSchemaError";
    this.privateTarget = privateTarget;
    this.code = "code" in cause ? cause.code : undefined;
    this.type = "type" in cause ? cause.type : undefined;
  }
}

function isSchemaBehind(error: Error): boolean {
  return (
    ("type" in error && SCHEMA_BEHIND_TYPES.includes(error.type)) ||
    ("code" in error && SCHEMA_BEHIND_CODES.includes(error.code))
  );
}

function targetTagged<Client extends RoutableStatementClient>(
  connection: ClickHouseConnection<Client>,
  vendor: Client,
  error: unknown,
): unknown {
  if (!(error instanceof Error) || !isSchemaBehind(error)) return error;
  const privateTarget = connection.privateTargetOf(vendor);
  return privateTarget === undefined
    ? error
    : new PrivateTargetSchemaError({ privateTarget, cause: error });
}

/** The answer, or, once cancelled, the refusal a statement gets that is cancelled in the queue. */
function unlessAborted<Answer>({
  answer,
  signal,
}: {
  answer: Promise<Answer>;
  signal: AbortSignalLike | undefined;
}): Promise<Answer> {
  if (signal === undefined) return answer;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new AcquireAbortedError());
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    void answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Fits a statement's settings to its organisation's own server; the shared server's go unread. A
 * failed read leaves the statement as it is, and a cancelled one stops waiting for the answer.
 */
class OwnServerSettings<Client extends RoutableStatementClient> {
  /** Read once per server, for a statement naming threads, until the server refuses the number. */
  private readonly caps = new WeakMap<Client, Promise<number | undefined>>();

  constructor(private readonly connection: ClickHouseConnection<Client>) {}

  async fitted<Request extends InsertRequest | QueryRequest>(
    vendor: Client,
    request: Request,
  ): Promise<Request> {
    const { settings, signal } = request;
    if (settings === undefined || this.connection.privateTargetOf(vendor) === undefined) {
      return request;
    }
    let fitted = settings;
    if (settings.max_threads !== undefined) {
      const cap = await unlessAborted({ answer: this.capOf(vendor), signal });
      fitted = withinThreadCap({ settings: fitted, cap });
    }
    // Read every time: a plan that gains replicas must get its quorum back without a restart.
    if (namesAutoQuorum(settings)) {
      const rows = await unlessAborted({ answer: rowsOf(vendor, REPLICA_COUNT_QUERY), signal });
      fitted = withinQuorum({ settings: fitted, rows });
    }
    return { ...request, settings: fitted };
  }

  /** Drops the cap where the server refused the thread count, so the next statement reads it. */
  learnFrom(vendor: Client, error: unknown): void {
    if (isThreadCapRefusal(error)) this.caps.delete(vendor);
  }

  private capOf(vendor: Client): Promise<number | undefined> {
    const known = this.caps.get(vendor);
    if (known !== undefined) return known;
    const read = rowsOf(vendor, THREAD_CAP_QUERY).then((rows) => {
      if (rows === undefined) this.caps.delete(vendor);
      return threadCapOf(rows ?? []);
    });
    this.caps.set(vendor, read);
    return read;
  }
}

/**
 * Keeps this client's FINAL reads inside their time bound on every server, the shared one included.
 * LangWatchQL reads with a client of its own, whose settings profile does the same.
 */
class FinalReadSettings<Client extends RoutableStatementClient> {
  /** Read once per server; asked again after `until` where the server did not know the setting. */
  private readonly opening = new WeakMap<Client, { answer: Promise<boolean>; until: number }>();

  async fitted<Request extends InsertRequest | QueryRequest>(
    vendor: Client,
    request: Request,
  ): Promise<Request> {
    if (!("sql" in request) || !readsFinal(request.sql)) return request;
    const { settings, signal } = request;
    if (settings !== undefined && FINAL_PRUNING_SETTING in settings) return request;
    const isOpening = await unlessAborted({ answer: this.opensEveryPartition(vendor), signal });
    if (!isOpening) return request;
    return { ...request, settings: { ...settings, ...FINAL_PRUNING_SETTINGS } };
  }

  /** Forgets a server's answer once it refuses the setting, so the next FINAL read asks again. */
  forget(vendor: Client): void {
    this.opening.delete(vendor);
  }

  private opensEveryPartition(vendor: Client): Promise<boolean> {
    const known = this.opening.get(vendor);
    if (known !== undefined && nowEpochMs() < known.until) return known.answer;
    const read = {
      until: Infinity,
      answer: rowsOf(vendor, FINAL_PRUNING_QUERY).then((rows) => {
        if (rows === undefined) this.opening.delete(vendor);
        if (rows?.length === 0) read.until = nowEpochMs() + FINAL_PRUNING_ASK_AGAIN_MS;
        return opensEveryPartition(rows ?? []);
      }),
    };
    this.opening.set(vendor, read);
    return read.answer;
  }
}

/** A system read's rows; undefined where the server did not answer it. */
async function rowsOf(
  vendor: RoutableStatementClient,
  query: string,
): Promise<readonly unknown[] | undefined> {
  try {
    const rows = await (await vendor.query({ query, format: "JSONEachRow" })).json();
    return Array.isArray(rows) ? rows : [];
  } catch {
    return undefined;
  }
}

export function routingDriver<Client extends RoutableStatementClient>(
  connection: ClickHouseConnection<Client>,
): QueryDriver {
  const own = new OwnServerSettings(connection);
  const final = new FinalReadSettings<Client>();
  const failed = (vendor: Client, error: unknown): unknown => {
    own.learnFrom(vendor, error);
    return targetTagged(connection, vendor, error);
  };
  /**
   * Runs a statement with its server's settings. Behind one address an older server may refuse the
   * FINAL setting this driver added: it reads right without it, so the statement is sent once more.
   */
  const fittedRun = async <Request extends InsertRequest | QueryRequest, Result>(
    vendor: Client,
    asked: Request,
    run: (request: Request) => Promise<Result>,
  ): Promise<Result> => {
    const plain = await own.fitted(vendor, asked);
    const request = await final.fitted(vendor, plain);
    try {
      return await run(request);
    } catch (error) {
      if (request === plain || !isUnknownSettingRefusal(error)) throw error;
      final.forget(vendor);
      return run(plain);
    }
  };
  /** Runs one statement on its server, naming its private target on a schema-behind failure. */
  const sent = async <Request extends InsertRequest | QueryRequest, Result>(
    asked: Request,
    run: (vendor: Client, request: Request) => Promise<Result>,
  ): Promise<Result> => {
    const server = await serverFor(connection, asked);
    const vendor =
      asked.writeDatabase === undefined
        ? server
        : connection.inDatabase({ client: server, database: asked.writeDatabase });
    try {
      return await fittedRun(vendor, asked, (request) => run(vendor, request));
    } catch (error) {
      throw failed(vendor, error);
    }
  };
  return {
    async insert(asked: InsertRequest): Promise<void> {
      await sent(asked, (vendor, request) => vendor.insert(insertParams(request)));
    },

    async command(asked: QueryRequest): Promise<void> {
      await sent(asked, (vendor, request) => vendor.command(queryParams(request)));
    },

    execute<Row>(asked: QueryRequest): Promise<QueryResult<Row>> {
      return sent(asked, async (vendor, request) => {
        const started = nowInstant().epochMilliseconds;
        const resultSet = await sendRead(vendor, request);
        const rows = (await resultSet.json()) as Row[];
        refuseInbandException(rows);
        return { rows, stats: { durationMs: nowInstant().epochMilliseconds - started } };
      });
    },

    async *stream<Row>(asked: QueryRequest): AsyncGenerator<Row[]> {
      const vendor = await serverFor(connection, asked);
      try {
        const resultSet = await fittedRun(vendor, asked, (request) => sendRead(vendor, request));
        for await (const batch of resultSet.stream<Row>()) {
          const rows = batch.map((row) => row.json());
          refuseInbandException(rows);
          yield rows;
        }
      } catch (error) {
        throw failed(vendor, error);
      }
    },
  };
}
