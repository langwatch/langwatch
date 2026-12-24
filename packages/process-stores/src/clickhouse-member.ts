/** One ClickHouse client that routes itself. Modules never resolve endpoints
 * because every statement carries tenantId filtering, enforced by this driver. */
import {
  createClient,
  type ClickHouseClient,
  type ClickHouseClientConfigOptions,
  type ClickHouseSettings,
} from "@clickhouse/client";
import {
  ClickHouseClientFactory,
  ClickHouseConfigService,
  ClickHouseConnectionService,
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseQueryClient,
  ClickHouseShutdownService,
  ClickHouseStatementAdmission,
  ClickHouseUnavailableErrorFactory,
  DEFAULT_MIN_STATEMENT_QUEUE_DEPTH,
  DEFAULT_STATEMENT_QUEUE_DEPTH_PER_SLOT,
  detectColdScan,
  MANAGED_SERVER_QUERY_SETTINGS,
  MANAGED_SERVER_STARTING_STATEMENTS,
  managedStatementShare,
  QUERY_LIMIT_QUERY,
  queryLimitOf,
  RetryPolicy,
  routingDriver,
  SERVER_QUERY_LIMIT_QUERY,
  setIdIndexMissLogger,
  setWindowedReadMetrics,
  SHARED_CLICKHOUSE_TARGET,
  StatementReporter,
  TenantGuard,
  vendorLoggerClassFor,
  type StatementMetrics,
  type VendorLogSink,
  type WindowedReadMetrics,
  type ClickHouseClientCreationInput,
  type ClickHouseLaneStats,
  type ClickHouseStatementOperation,
  type TenantDirectory,
} from "@langwatch/clickhouse-client";
import { CLICKHOUSE_STATEMENT_RETRY_MESSAGE_FRAGMENTS } from "@langwatch/eventing";
import { HandledError, remediation } from "@langwatch/handled-error";
import type { LimiterStats } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import { counter, histogram, observableGauge } from "@langwatch/observability/metrics";

import {
  authenticatedFromFile,
  ClickHousePasswordFile,
  usernameOf,
} from "./clickhouse-password-file.ts";
import { privateRoutesOnTheSharedServer } from "./clickhouse-routes.ts";
import type { ClickHouseConfig, ClickHousePrivateRoute } from "./config.ts";
import type { BuiltMember } from "./datastore-members.ts";
import { PrivateDataplaneRefusals } from "./private-dataplane-refusal.ts";

/** The vendor client, built once per physical endpoint this process reaches. */
class VendorClickHouseClientFactory extends ClickHouseClientFactory<ClickHouseClient> {
  private readonly logSink = createLogger("langwatch:clickhouse:driver");

  private readonly config: ClickHouseConfig;
  private readonly sharedPasswordFile: ClickHousePasswordFile | undefined;

  constructor({
    config,
    sharedPasswordFile,
  }: {
    config: ClickHouseConfig;
    sharedPasswordFile: ClickHousePasswordFile | undefined;
  }) {
    super();
    this.config = config;
    this.sharedPasswordFile = sharedPasswordFile;
  }

  create(input: ClickHouseClientCreationInput): ClickHouseClient {
    const client = createClient(
      vendorClickHouseClientOptions({ config: this.config, input, logSink: this.logSink }),
    );
    // Only the shared endpoint: a private route carries its own credentials in its URL.
    if (input.instance !== "shared" || this.sharedPasswordFile === undefined) return client;
    return authenticatedFromFile({
      client,
      username: usernameOf(input.url),
      passwordFile: this.sharedPasswordFile,
    });
  }
}

/**
 * The driver logs through the process's logger, whose policy drops the driver's own error: the
 * retry wrapper warns per attempt, and only the final failure reaches the caller.
 */
export function vendorClickHouseClientOptions({
  config,
  input,
  logSink,
}: {
  config: ClickHouseConfig;
  input: Pick<ClickHouseClientCreationInput, "url" | "maxOpenConnections" | "instance">;
  logSink: VendorLogSink;
}): ClickHouseClientConfigOptions {
  return {
    url: input.url,
    max_open_connections: input.maxOpenConnections,
    // A private route crosses the customer's network, whose gateway may forget an idle
    // connection without closing it: a fresh one per statement is never such a socket (ADR-114).
    ...(input.instance === SHARED_CLICKHOUSE_TARGET ? {} : { keep_alive: { enabled: false } }),
    ...(config.requestTimeoutMs === undefined ? {} : { request_timeout: config.requestTimeoutMs }),
    clickhouse_settings: {
      ...vendorClickHouseSettings(config.settings),
      ...(isManagedServer({ config, instance: input.instance })
        ? MANAGED_SERVER_QUERY_SETTINGS
        : {}),
    },
    log: { LoggerClass: vendorLoggerClassFor(logSink) },
  };
}

function isManagedServer({
  config,
  instance,
}: {
  config: ClickHouseConfig;
  instance: string;
}): boolean {
  if (instance === SHARED_CLICKHOUSE_TARGET) return false;
  return (config.privateRoutes ?? []).some(
    (route) => route.organizationId === instance && route.isManaged === true,
  );
}

/** JS Dates travel as ISO strings, which ClickHouse parses only best-effort, as main always set. */
export function vendorClickHouseSettings(
  settings: ClickHouseConfig["settings"],
): ClickHouseSettings {
  // The id-index view dedup setting is per insert (routingDriver), since async inserts refuse it.
  return { date_time_input_format: "best_effort", ...settings };
}

/** Per-statement latency and outcome counts, under the names main's dashboards read. */
function clickHouseStatementMetrics(): StatementMetrics {
  const duration = histogram({
    name: "clickhouse_query_duration_seconds",
    description: "Duration of ClickHouse queries in seconds",
  });
  const total = counter({
    name: "clickhouse_query_total",
    description: "Total number of ClickHouse queries",
  });

  return {
    observeDuration: ({ queryType, table, durationSeconds }) =>
      duration.observe(durationSeconds, { query_type: queryType, table }),
    incrementCount: ({ queryType, outcome }) =>
      total.inc({ query_type: queryType, status: outcome }),
  };
}

/** Windowed reads by table and the path each took, under main's metric name. */
function clickHouseWindowedReadMetrics(): WindowedReadMetrics {
  const total = counter({
    name: "clickhouse_windowed_read_total",
    description: "Total number of ClickHouse windowed reads by table and outcome",
  });

  return { record: ({ table, outcome }) => total.inc({ table, outcome }) };
}

/** Every statement or batch that skipped the tenant check, counted by table and logged at debug. */
function skippedTenantChecks(): TenantGuard {
  const skipped = counter({
    name: "clickhouse_tenant_check_skipped_total",
    description: "ClickHouse statements and batches that set SKIP_TENANT_CHECK",
  });
  const logger = createLogger("langwatch:clickhouse:tenant-guard");

  return new TenantGuard({
    onUnscoped: ({ operation, table, tenantId }) => {
      skipped.inc({ operation, table });
      logger.debug({ operation, table, tenantId }, "tenant check skipped");
    },
  });
}

/** The shared endpoint's statement bound; each private organisation's reports under its own id. */
const STATEMENT_BOUND_INSTANCE = "routed";

/**
 * Main's refusal for a statement no slot freed for in time (origin/main traces/errors.ts). A
 * package may not import the trace contract's twin; both answer the one registered code.
 */
class ClickHouseOverloadedError extends HandledError {
  declare readonly code: "clickhouse_overloaded";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super("clickhouse_overloaded", "Too many queries in flight", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
      ...remediation("clickhouse_overloaded"),
      reasons: options.reasons,
    });
    this.name = "ClickHouseOverloadedError";
  }
}

export class OverloadedRefusal extends ClickHouseOverloadErrorFactory {
  create({ cause }: { cause: unknown }): unknown {
    return new ClickHouseOverloadedError({ reasons: cause instanceof Error ? [cause] : [] });
  }
}

/** Main's refusal for a read whose ClickHouse did not answer (analytics-contract's twin). */
class ClickHouseUnavailableError extends HandledError {
  declare readonly code: "clickhouse_unavailable";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super("clickhouse_unavailable", "Database temporarily unavailable", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
      ...remediation("clickhouse_unavailable"),
      reasons: options.reasons,
    });
    this.name = "ClickHouseUnavailableError";
  }
}

export class UnavailableRefusal extends ClickHouseUnavailableErrorFactory {
  create({ cause }: { cause: Error }): unknown {
    return new ClickHouseUnavailableError({ reasons: [cause] });
  }
}

/** One entry per lane, so a saturated insert lane cannot hide behind an idle read lane. */
const limiterProbes = new Map<string, () => readonly ClickHouseLaneStats[]>();

observableGauge(
  {
    name: "clickhouse_statements_in_flight",
    description: "ClickHouse statements this process currently has in flight",
  },
  (observer) => {
    for (const [instance, lanes] of limiterProbes) {
      for (const { lane, inFlight } of lanes()) observer.observe(inFlight, { instance, lane });
    }
  },
);

observableGauge(
  {
    name: "clickhouse_statements_queued",
    description: "ClickHouse statements waiting for a concurrency slot in this process",
  },
  (observer) => {
    for (const [instance, lanes] of limiterProbes) {
      for (const { lane, queued } of lanes()) observer.observe(queued, { instance, lane });
    }
  },
);

/** Slot waits, refusals and the queue, under main's names (origin/main clickhouse/metrics.ts). */
export class StatementBoundTelemetry extends ClickHouseManagedClientTelemetry {
  private readonly wait = histogram({
    name: "clickhouse_statement_wait_seconds",
    description: "Time a ClickHouse statement waited for a concurrency slot",
  });
  private readonly shed = counter({
    name: "clickhouse_statements_shed_total",
    description: "ClickHouse statements refused because the concurrency wait queue was full",
  });

  registerLimiter({
    instance,
    stats,
    lanes,
  }: {
    instance: string;
    stats: () => LimiterStats;
    lanes?: () => readonly ClickHouseLaneStats[];
  }): void {
    limiterProbes.set(instance, lanes ?? (() => [{ lane: "all", ...stats() }]));
  }

  unregisterLimiter(instance: string): void {
    limiterProbes.delete(instance);
  }

  observeStatementWait({
    instance,
    operation,
    seconds,
  }: {
    instance: string;
    operation: ClickHouseStatementOperation;
    seconds: number;
  }): void {
    this.wait.observe(seconds, { instance, operation });
  }

  incrementStatementsShed({
    instance,
    operation,
  }: {
    instance: string;
    operation: ClickHouseStatementOperation;
  }): void {
    this.shed.inc({ instance, operation });
  }
}

/** A private route naming the shared server adds its own bound to the shared one (ADR-114). */
function warnOfPrivateRoutesOnTheSharedServer({
  sharedUrl,
  routes,
}: {
  sharedUrl: string | undefined;
  routes: readonly ClickHousePrivateRoute[];
}): void {
  const logger = createLogger("langwatch:stores:clickhouse-routes");
  for (const route of privateRoutesOnTheSharedServer({ sharedUrl, routes })) {
    logger.warn(
      { organizationId: route.organizationId, variable: route.variable },
      "ClickHouse private route names the shared server: its own statement bound adds to the shared one",
    );
  }
}

/** How long a failed read of a managed server's limit waits before it is tried again. */
const QUERY_LIMIT_RETRY_MS = 30_000;

/** The lowest limit a managed server sets on its users or on itself. */
async function readStatementLimit(
  client: Pick<ClickHouseClient, "query">,
): Promise<number | undefined> {
  const rowsOf = async (query: string) =>
    (await client.query({ query, format: "JSONEachRow" })).json();
  const [users, server] = await Promise.all([
    rowsOf(QUERY_LIMIT_QUERY),
    rowsOf(SERVER_QUERY_LIMIT_QUERY).catch(() => []),
  ]);
  return queryLimitOf([...users, ...server]);
}

/**
 * Reads how many statements a managed server runs at once and raises the organisation's bound to
 * this process's share. Until it answers the bound stays small, so no statement waits for it.
 * Returns what ends the retries.
 */
function raiseToManagedLimit({
  instance,
  readLimit,
  raise,
}: {
  instance: string;
  readLimit: () => Promise<number | undefined>;
  raise: (limit: number | undefined) => void;
}): () => void {
  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = async (): Promise<void> => {
    try {
      const limit = await readLimit();
      if (!isClosed) raise(limit);
    } catch (error) {
      if (isClosed) return;
      createLogger("langwatch:clickhouse:statement-limit").warn(
        { instance, error, retryInMs: QUERY_LIMIT_RETRY_MS },
        "A managed ClickHouse did not answer its statement limit: one read and one insert at a time until it does",
      );
      timer = setTimeout(() => void attempt(), QUERY_LIMIT_RETRY_MS);
      timer.unref();
    }
  };
  void attempt();
  return () => {
    isClosed = true;
    clearTimeout(timer);
  };
}

/** Raises a managed organisation's bound to this process's share of its server's limit. */
function raiseToShare({
  instance,
  bound,
  limit,
  configured,
  fleet,
}: {
  instance: string;
  bound: ClickHouseStatementAdmission;
  limit: number | undefined;
  configured: number;
  fleet: ClickHouseConfig["poolSizing"];
}): void {
  const maxConcurrent = managedStatementShare({ configured, limit, fleet });
  bound.raiseTo(maxConcurrent);
  createLogger("langwatch:clickhouse:statement-limit").info(
    { instance, serverLimit: limit, maxConcurrent },
    "ClickHouse statement concurrency set from a managed server's limit",
  );
}

/** What makes the shared endpoint ready; one organisation's own route never makes it unready. */
function sharedAnswerOf({ connection }: { connection: { shared(): ClickHouseClient } }) {
  return async () => {
    const result = await connection.shared().ping();
    if (!result.success) throw result.error;
  };
}

/** The private routes as the connection takes them. */
function privateRouteFamilyOf({ config }: { config: ClickHouseConfig }) {
  return {
    privateRoutes: (config.privateRoutes ?? []).map((route) => ({
      organizationId: route.organizationId,
      url: route.url,
      // A credential-free operator label. The organization's own id is the
      // only name this process knows that is safe to print.
      cluster: route.organizationId,
    })),
    malformedPrivateRoutes: config.malformedRoutes ?? [],
    retiredPrivateRoutes: config.retiredRoutes ?? [],
  };
}

/** The variable that names each private route, well formed or not. */
function privateRouteVariablesOf({ config }: { config: ClickHouseConfig }) {
  return [
    ...(config.privateRoutes ?? []).flatMap(({ organizationId, label, variable }) =>
      variable === undefined
        ? []
        : [{ organizationId, label: label ?? "", variable, state: "present" as const }],
    ),
    ...(config.malformedRoutes ?? []).map((route) => ({ ...route, state: "malformed" as const })),
  ];
}

/**
 * The routed client, and the close that shuts every endpoint it opened. The
 * tenant guard is outermost, so a statement that cannot name its tenant is
 * refused before it costs a route lookup, a slot or a socket.
 */
export function buildClickHouse(options: {
  config: ClickHouseConfig;
  directory: TenantDirectory;
}): BuiltMember<ClickHouseQueryClient> {
  const { config } = options;
  const sharedUrl = config.url?.trim();
  // Read before anything opens, so an unreadable file stops the boot by name.
  const sharedPasswordFile =
    sharedUrl && config.passwordFile
      ? ClickHousePasswordFile.open({ path: config.passwordFile })
      : undefined;
  const configuration = ClickHouseConfigService.create().resolve({
    ...(sharedUrl ? { shared: { url: sharedUrl, cluster: "shared" } } : {}),
    ...privateRouteFamilyOf({ config }),
    ...(config.poolSizing === undefined ? {} : { poolSizing: config.poolSizing }),
  });

  warnOfPrivateRoutesOnTheSharedServer({ sharedUrl, routes: config.privateRoutes ?? [] });

  const connection = ClickHouseConnectionService.create({
    directory: options.directory,
    clientFactory: new VendorClickHouseClientFactory({ config, sharedPasswordFile }),
    refusal: PrivateDataplaneRefusals.create().forClickHouse(),
    ...(config.maxTenantCacheEntries === undefined
      ? {}
      : { maxTenantCacheEntries: config.maxTenantCacheEntries }),
  }).connect(configuration);

  setWindowedReadMetrics(clickHouseWindowedReadMetrics());
  setIdIndexMissLogger(createLogger("langwatch:clickhouse:id-index"));
  const reporter = new StatementReporter({
    metrics: clickHouseStatementMetrics(),
    noticeLogger: createLogger("langwatch:clickhouse:resilient"),
    outcomeLogger: createLogger("langwatch:clickhouse:query"),
    detectColdScan,
  });

  const telemetry = new StatementBoundTelemetry();
  const boundInstances: string[] = [];
  // Each private organisation gets a bound of its own: one that hangs never fills the shared one.
  const configuredStatements = config.maxConcurrentStatements ?? configuration.poolSizing.size;
  const statementBound = ({
    instance,
    maxConcurrent = configuredStatements,
  }: {
    instance: string;
    maxConcurrent?: number;
  }) => {
    const admission = new ClickHouseStatementAdmission({
      instance,
      maxConcurrent,
      // A bound that starts small queues as many as the configured one does.
      minimumStatementQueueDepth: Math.max(
        DEFAULT_MIN_STATEMENT_QUEUE_DEPTH,
        configuredStatements * DEFAULT_STATEMENT_QUEUE_DEPTH_PER_SLOT,
      ),
      telemetry,
      overloadErrorFactory: new OverloadedRefusal(),
      logger: createLogger("langwatch:clickhouse:statement-limit"),
      reserveShare: config.statementLaneReserveShare,
    });
    telemetry.registerLimiter({
      instance,
      stats: () => admission.stats(),
      lanes: () => admission.laneStats(),
    });
    boundInstances.push(instance);
    return admission;
  };
  const admission = statementBound({ instance: STATEMENT_BOUND_INSTANCE });

  const limitReads: (() => void)[] = [];
  const privateStatementBound = ({ target }: { target: string }) => {
    if (!isManagedServer({ config, instance: target })) return statementBound({ instance: target });
    const bound = statementBound({
      instance: target,
      maxConcurrent: Math.min(MANAGED_SERVER_STARTING_STATEMENTS, configuredStatements),
    });
    limitReads.push(
      raiseToManagedLimit({
        instance: target,
        readLimit: () => readStatementLimit(connection.resolveOrganization(target)),
        raise: (limit) =>
          raiseToShare({
            instance: target,
            bound,
            limit,
            configured: configuredStatements,
            fleet: config.poolSizing,
          }),
      }),
    );
    return bound;
  };

  const client = new ClickHouseQueryClient({
    driver: routingDriver(connection),
    tenantGuard: skippedTenantChecks(),
    retries: new RetryPolicy({
      transientMessageFragments: CLICKHOUSE_STATEMENT_RETRY_MESSAGE_FRAGMENTS,
      onRetry: ({ request, attempt, maxAttempts, delayMs, error, level }) =>
        reporter.retryNotice({
          operation: request?.kind === "write" ? "insert" : "query",
          attempt,
          maxAttempts,
          delayMs,
          error,
          level,
        }),
    }),
    reporter,
    limiter: admission,
    privateTargetLimiter: privateStatementBound,
    unavailableErrorFactory: new UnavailableRefusal(),
    overloadErrorFactory: new OverloadedRefusal(),
    privateRoutes: new Map(
      (config.privateRoutes ?? []).map((route) => [route.organizationId, route.url]),
    ),
    privateRouteVariables: privateRouteVariablesOf({ config }),
    organizationOf: (tenantId) => connection.organizationOf(tenantId),
    routeTenantSet: ({ tenantIds, organizationId }) =>
      connection.routeTenantSet({ tenantId: tenantIds[0] ?? "", tenantIds, organizationId }),
    placementOf: (tenantId) => connection.placementOf(tenantId),
  });

  return {
    value: client,
    close: () => {
      for (const endRead of limitReads) endRead();
      for (const instance of boundInstances) telemetry.unregisterLimiter(instance);
      return ClickHouseShutdownService.create().shutdown(connection);
    },
    ...(configuration.shared === undefined ? {} : { answer: sharedAnswerOf({ connection }) }),
  };
}
