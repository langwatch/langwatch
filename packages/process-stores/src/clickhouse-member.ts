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
  type ClickHouseConfiguration,
  ClickHouseConnectionService,
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseQueryClient,
  ClickHouseShutdownService,
  ClickHouseStatementAdmission,
  ClickHouseUnavailableErrorFactory,
  ClickHouseWritesHeldError,
  DEFAULT_MIN_STATEMENT_QUEUE_DEPTH,
  DEFAULT_STATEMENT_QUEUE_DEPTH_PER_SLOT,
  detectColdScan,
  MANAGED_SERVER_QUERY_SETTINGS,
  MANAGED_SERVER_STARTING_STATEMENTS,
  managedStatementShare,
  OrganizationMoves,
  isPlacementId,
  placementIdsOf,
  QUERY_LIMIT_QUERY,
  queryLimitOf,
  QueryTracer,
  RetryPolicy,
  routingDriver,
  SERVER_QUERY_LIMIT_QUERY,
  setIdIndexMissLogger,
  setWindowedReadMetrics,
  SHARED_CLICKHOUSE_TARGET,
  ShadowSampler,
  StatementReporter,
  SystemIdentityAbsentErrorFactory,
  TenantGuard,
  vendorLoggerClassFor,
  type StatementMetrics,
  type VendorLogSink,
  type WindowedReadMetrics,
  type ClickHouseClientCreationInput,
  type ClickHouseConnection,
  type ClickHouseLaneStats,
  type ClickHouseQueryClientOptions,
  type ClickHouseStatementOperation,
  type IdentityOperation,
  type MovingOrganizations,
  type TenantDirectory,
} from "@langwatch/clickhouse-client";
import { CLICKHOUSE_STATEMENT_RETRY_MESSAGE_FRAGMENTS } from "@langwatch/eventing";
import { HandledError, remediation } from "@langwatch/handled-error";
import type { LimiterStats } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import { counter, histogram, observableGauge } from "@langwatch/observability/metrics";

import {
  clickhouseIdentitiesOf,
  enforcingReaderIdentityOf,
  systemVariablesBesideReaderAndWriter,
} from "./clickhouse-identities.ts";
import {
  authenticatedFromFile,
  ClickHousePasswordFile,
  usernameOf,
} from "./clickhouse-password-file.ts";
import { privateRoutesOnTheSharedServer } from "./clickhouse-routes.ts";
import { clickHouseStatementTracer } from "./clickhouse-statement-spans.ts";
import type {
  ClickHouseConfig,
  ClickHousePrivateRoute,
  MalformedPrivateVariable,
  ProcessConfig,
} from "./config.ts";
import type { BuiltMember } from "./datastore-members.ts";
import type { OrganizationMoveRecords } from "./organization-move-records.ts";
import { OrganizationMoveWatch, servingProcessId } from "./organization-move-watch.ts";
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

/**
 * The name a server's replicas are asked together by. None on a managed server: it refuses the
 * app's user a query to other replicas, so the one that answers speaks for them.
 */
export function clusterNameOf(server: {
  config: ClickHouseConfig;
  instance: string;
}): string | undefined {
  return isManagedServer(server) ? undefined : server.config.cluster;
}

function warnClusterUnknown(server: { cluster: string; replicas: number }): void {
  createLogger("langwatch:clickhouse:mutations").warn(
    server,
    "this ClickHouse server does not know the cluster CLICKHOUSE_CLUSTER names, so a delete is " +
      "checked on one of its replicas only",
  );
}

function isManagedServer({
  config,
  instance,
}: {
  config: ClickHouseConfig;
  instance: string;
}): boolean {
  if (instance === SHARED_CLICKHOUSE_TARGET) return false;
  const identities = [
    config.privateRoutes,
    config.readerPrivateRoutes,
    config.writerPrivateRoutes,
    config.stagedRoutes,
  ];
  return identities.some((routes) =>
    routes?.some((route) => route.organizationId === instance && route.isManaged === true),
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
    observeDuration: ({ queryType, table, target, durationSeconds }) =>
      duration.observe(durationSeconds, { query_type: queryType, table, target }),
    incrementCount: ({ queryType, target, outcome }) =>
      total.inc({ query_type: queryType, target, status: outcome }),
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

  constructor(options: { reasons?: readonly Error[]; retryAfterMs?: number | undefined } = {}) {
    const { retryAfterMs } = options;
    super("clickhouse_overloaded", "Too many queries in flight", {
      ...(retryAfterMs === undefined ? {} : { meta: { retryAfterMs } }),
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
    return new ClickHouseOverloadedError({
      reasons: cause instanceof Error ? [cause] : [],
      retryAfterMs: cause instanceof ClickHouseWritesHeldError ? cause.retryAfterMs : undefined,
    });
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

/** A reader-only process asked for a statement only the system identity sends (ADR-272). */
class ClickHouseSystemIdentityAbsentError extends HandledError {
  declare readonly code: "clickhouse_system_identity_absent";

  constructor(
    readonly operation: IdentityOperation,
    readonly table: string | undefined,
  ) {
    super("clickhouse_system_identity_absent", "This process cannot run this analytics statement", {
      httpStatus: 500,
      fault: "platform",
      // Read by the operator in the logged error: which statement was refused, and where.
      meta: { operation, ...(table === undefined ? {} : { table }) },
      ...remediation("clickhouse_system_identity_absent"),
    });
    this.name = "ClickHouseSystemIdentityAbsentError";
  }
}

export class SystemIdentityAbsentRefusal extends SystemIdentityAbsentErrorFactory {
  create({
    operation,
    table,
  }: {
    operation: IdentityOperation;
    table: string | undefined;
  }): unknown {
    return new ClickHouseSystemIdentityAbsentError(operation, table);
  }
}

/**
 * ADR-272 Rollout 3: sampled reader reads re-run on the enforcing identity, counted by table when
 * the policy would hide rows; a count above the rows and an aggregate read are counted apart. A
 * private organisation is never sampled: its refusal is no failure.
 */
function shadowSamplerOf({
  driver,
  rate,
}: {
  driver: ReturnType<typeof routingDriver>;
  rate: number;
}): ShadowSampler {
  const diverged = counter({
    name: "clickhouse_shadow_divergence_total",
    description: "Sampled ClickHouse reads whose enforced count is below the rows returned",
  });
  const failed = counter({
    name: "clickhouse_shadow_rerun_failed_total",
    description: "Sampled ClickHouse reads whose enforcing re-run failed",
  });
  const grown = counter({
    name: "clickhouse_shadow_grown_total",
    description: "Sampled ClickHouse reads whose enforced count exceeds the rows returned",
  });
  const notComparable = counter({
    name: "clickhouse_shadow_not_comparable_total",
    description: "Sampled ClickHouse aggregate reads, which a row count cannot compare",
  });
  const logger = createLogger("langwatch:clickhouse:shadow");
  return new ShadowSampler({
    driver,
    rate,
    onDivergence: ({ table, returned, enforced, direction }) => {
      if (direction === "grown") {
        grown.inc({ table });
        logger.info({ table, returned, enforced }, "rows were written between the two reads");
        return;
      }
      diverged.inc({ table });
      logger.warn({ table, returned, enforced }, "the reader's policy would hide rows");
    },
    onNotComparable: ({ table }) => notComparable.inc({ table }),
    onFailure: ({ table, error }) => {
      if (HandledError.isHandled(error) && error.code === "private_dataplane_unavailable") return;
      failed.inc({ table });
      logger.warn({ table, error }, "the enforcing re-run failed");
    },
  });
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

/** Ready once shared answers and the record of moves was read; a failed read blocks nothing. */
function answerOf({
  shared,
  watch,
}: {
  shared: () => Promise<void>;
  watch: OrganizationMoveWatch | undefined;
}) {
  return async () => {
    await Promise.all([shared(), watch?.firstLook()]);
  };
}

/** Shadow posture (ADR-272 Decided 4): the api still boots, and says which variables to unset. */
function warnOfSystemCredential({
  config,
  role,
}: {
  config: ClickHouseConfig;
  role: ProcessConfig["role"] | undefined;
}): void {
  if (role !== "api") return;
  const variables = systemVariablesBesideReaderAndWriter({ config });
  if (variables.length === 0) return;
  createLogger("langwatch:clickhouse:identities").warn(
    { variables },
    "the api holds the system ClickHouse credential beside the reader and the writer; ADR-272 gives it to the worker and the tasks only",
  );
}

/** One connection per identity this process holds (ADR-272); the system's comes first. */
function connectIdentities({
  config,
  directory,
  moving,
}: {
  config: ClickHouseConfig;
  directory: TenantDirectory;
  moving?: MovingOrganizations | undefined;
}) {
  const identities = clickhouseIdentitiesOf({ config });
  // Read before anything opens, so an unreadable file stops the boot by name.
  const sharedPasswordFile =
    identities.system?.shared !== undefined && config.passwordFile
      ? ClickHousePasswordFile.open({ path: config.passwordFile })
      : undefined;
  const connect = (
    configuration: ClickHouseConfiguration,
    passwordFile: ClickHousePasswordFile | undefined,
    movingHere?: MovingOrganizations,
  ) =>
    ClickHouseConnectionService.create({
      directory,
      ...(movingHere === undefined ? {} : { moving: movingHere }),
      clientFactory: new VendorClickHouseClientFactory({
        config,
        sharedPasswordFile: passwordFile,
      }),
      refusal: PrivateDataplaneRefusals.create().forClickHouse(),
      ...(config.maxTenantCacheEntries === undefined
        ? {}
        : { maxTenantCacheEntries: config.maxTenantCacheEntries }),
    }).connect(configuration);
  // The password file is the system user's; the reader's credential is in its URL.
  const system = identities.system && connect(identities.system, sharedPasswordFile, moving);
  const reader = identities.reader && connect(identities.reader, undefined);
  // The writer only where the system is absent: beside it, every insert goes as the system.
  const writer =
    identities.system === undefined && identities.writer
      ? connect(identities.writer, undefined)
      : undefined;
  const enforcingIdentity = enforcingReaderIdentityOf({ config });
  const enforcing = enforcingIdentity && connect(enforcingIdentity, undefined);
  const connections = [system, reader, writer, enforcing].filter((each) => each !== undefined);
  const [connection] = connections;
  const configuration = identities.system ?? identities.reader;
  if (connection === undefined || configuration === undefined) {
    throw new Error("ClickHouse names no endpoint for the system or the reader identity.");
  }
  return { system, reader, writer, enforcing, connections, connection, configuration };
}

/** Whether this process connects as the system identity: a shared URL, or any route of its own. */
function holdsSystemEndpoint(config: ClickHouseConfig): boolean {
  return Boolean(config.url?.trim()) || (config.privateRoutes?.length ?? 0) > 0;
}

/** The routes the client names: the system's, or the reader's in a process holding no system. */
function clientRoutesOf({
  config,
  holdsSystem,
}: {
  config: ClickHouseConfig;
  holdsSystem: boolean;
}) {
  return {
    sharedUrl: (holdsSystem ? config.url : config.readerUrl)?.trim(),
    routes: (holdsSystem ? config.privateRoutes : config.readerPrivateRoutes) ?? [],
    malformedRoutes: (holdsSystem ? config.malformedRoutes : config.malformedReaderRoutes) ?? [],
  };
}

/**
 * The host name of each server, by the target a statement names: never the URL, with its login.
 * An organization is its own target only while its route is served, so a staged one names it too.
 */
function serverAddressesOf({
  sharedUrl,
  staged,
  routes,
}: {
  sharedUrl: string | undefined;
  staged: readonly ClickHousePrivateRoute[];
  routes: readonly ClickHousePrivateRoute[];
}): ReadonlyMap<string, string> {
  const endpoints = [
    ...(sharedUrl === undefined ? [] : [{ target: SHARED_CLICKHOUSE_TARGET, url: sharedUrl }]),
    ...[...staged, ...routes].map(({ organizationId, url }) => ({ target: organizationId, url })),
  ];
  return new Map(
    endpoints.flatMap(({ target, url }) =>
      URL.canParse(url) ? [[target, new URL(url).hostname] as const] : [],
    ),
  );
}

/** Each present route's variable and each malformed one's, as refusals name them. */
function routeVariablesOf({
  routes,
  malformedRoutes,
}: {
  routes: readonly ClickHousePrivateRoute[];
  malformedRoutes: readonly MalformedPrivateVariable[];
}) {
  return [
    ...routes.flatMap(({ organizationId, label, variable }) =>
      variable === undefined
        ? []
        : [{ organizationId, label: label ?? "", variable, state: "present" as const }],
    ),
    ...malformedRoutes.map((route) => ({ ...route, state: "malformed" as const })),
  ];
}

/** The organizations that may move while this process runs, and what they change as they do. */
interface MovingMember {
  readonly moves: OrganizationMoves;
  readonly watch: OrganizationMoveWatch | undefined;
  readonly connection: MovingOrganizations;
  readonly directory: TenantDirectory;
}

/**
 * Whether an organization can move while a process with this configuration runs: from the server
 * of a staged route, or to a placement and back. Any other process reads no record of moves.
 */
export function canFollowMoves({ stagedRoutes = [], privateRoutes = [] }: ClickHouseConfig) {
  if (stagedRoutes.length > 0) return true;
  return privateRoutes.some(({ organizationId }) => isPlacementId(organizationId));
}

/**
 * Follows the staged routes, and the placements' records, of a process that holds the system
 * identity alone. One that also holds a reader or a writer has no staged credential for it, so it
 * follows none and reports nothing: the driver of a move then stops and names it.
 */
function movingMemberOf({
  config,
  directory,
  role,
  moveRecords,
  routes,
}: {
  config: ClickHouseConfig;
  directory: TenantDirectory;
  role: ProcessConfig["role"] | undefined;
  moveRecords: OrganizationMoveRecords | undefined;
  routes: Map<string, string>;
}): MovingMember | undefined {
  const isAlone = !config.readerUrl?.trim() && !config.writerUrl?.trim();
  const staged = (config.stagedRoutes ?? []).map(({ organizationId, label, url }) => ({
    organizationId,
    label: label ?? "",
    url,
  }));
  if (moveRecords === undefined || !isAlone || !config.url?.trim()) return undefined;
  const moves = OrganizationMoves.create({
    staged,
    placements: placementIdsOf({ routes }),
    forgetRecorded: () => directory.forgetRecorded?.(),
    routes,
    whileHeld: role === "worker" ? "refuse" : "wait",
  });
  const recordedOf = directory.recordedPrivateDataplaneOf?.bind(directory);
  return {
    moves,
    watch: OrganizationMoveWatch.start({
      moves,
      records: moveRecords,
      processId: servingProcessId({ role: role ?? "none" }),
    }),
    connection: { moves, routes, staged },
    directory: {
      organizationForTenant: (tenantId) => directory.organizationForTenant(tenantId),
      ...(recordedOf === undefined
        ? {}
        : {
            recordedPrivateDataplaneOf: async (organizationId) => {
              const recorded = await recordedOf(organizationId);
              if (!moves.follows({ organizationId })) return recorded;
              return { ...recorded, clickhouseLabel: moves.recordedLabelOf({ organizationId }) };
            },
          }),
    },
  };
}

/** Where an organization is, for a caller that asks: never the server a move may have left. */
function serversKnownBy({
  moves,
  connection,
}: {
  moves: OrganizationMoves | undefined;
  connection: Pick<
    ClickHouseConnection<ClickHouseClient>,
    "organizationOf" | "placementOf" | "servingServerOf"
  >;
}): Required<Pick<ClickHouseQueryClientOptions, "placementOf" | "servingServerOf">> {
  return {
    servingServerOf: async (organizationId) => {
      if (moves?.isUnread({ organizationId }) === true) return { kind: "unavailable" };
      return connection.servingServerOf(organizationId);
    },
    placementOf: async (tenantId) => {
      const organizationOf = (id: string) => connection.organizationOf(id);
      await moves?.assertReadable({ request: { tenantId }, organizationOf });
      return connection.placementOf(tenantId);
    },
  };
}

/**
 * The routed client, and the close that shuts every endpoint it opened. The
 * tenant guard is outermost, so a statement that cannot name its tenant is
 * refused before it costs a route lookup, a slot or a socket.
 */
export function buildClickHouse(options: {
  config: ClickHouseConfig;
  directory: TenantDirectory;
  role?: ProcessConfig["role"] | undefined;
  /** The record of moving organizations; absent, a staged route is never served. */
  moveRecords?: OrganizationMoveRecords | undefined;
}): BuiltMember<ClickHouseQueryClient> {
  const { config } = options;
  const { sharedUrl, routes, malformedRoutes } = clientRoutesOf({
    config,
    holdsSystem: holdsSystemEndpoint(config),
  });
  const servedRoutes = new Map(routes.map((route) => [route.organizationId, route.url]));
  const moving = movingMemberOf({
    config,
    directory: options.directory,
    role: options.role,
    moveRecords: options.moveRecords,
    routes: servedRoutes,
  });
  const { system, reader, writer, enforcing, connections, connection, configuration } =
    connectIdentities({
      config,
      directory: moving?.directory ?? options.directory,
      moving: moving?.connection,
    });
  warnOfSystemCredential({ config, role: options.role });
  warnOfPrivateRoutesOnTheSharedServer({ sharedUrl, routes });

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
    driver: system && routingDriver(system),
    readerDriver: reader && routingDriver(reader),
    writerDriver: writer && routingDriver(writer),
    tenantGuard: skippedTenantChecks(),
    tracer: new QueryTracer({
      tracer: clickHouseStatementTracer({ fastShare: config.fastStatementTraceShare }),
    }),
    serverAddresses: serverAddressesOf({ sharedUrl, staged: config.stagedRoutes ?? [], routes }),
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
    systemIdentityAbsentErrorFactory: new SystemIdentityAbsentRefusal(),
    ...(enforcing === undefined || reader === undefined
      ? {}
      : {
          shadowSampler: shadowSamplerOf({
            driver: routingDriver(enforcing),
            rate: config.shadowSampleRate ?? 0,
          }),
        }),
    privateRoutes: servedRoutes,
    moves: moving?.moves,
    privateRouteVariables: routeVariablesOf({ routes, malformedRoutes }),
    organizationOf: (tenantId) => connection.organizationOf(tenantId),
    targetOfOrganization: (organizationId) => connection.targetOfOrganization(organizationId),
    ...serversKnownBy({ moves: moving?.moves, connection }),
    routeTenantSet: ({ tenantIds, organizationId }) =>
      connection.routeTenantSet({ tenantId: tenantIds[0] ?? "", tenantIds, organizationId }),
    clusterOf: (target) => clusterNameOf({ config, instance: target }),
    onClusterUnknown: warnClusterUnknown,
  });

  return {
    value: client,
    close: () => {
      moving?.watch?.stop();
      for (const endRead of limitReads) endRead();
      for (const instance of boundInstances) telemetry.unregisterLimiter(instance);
      return Promise.all(
        connections.map((each) => ClickHouseShutdownService.create().shutdown(each)),
      ).then(() => undefined);
    },
    ...(configuration.shared === undefined
      ? {}
      : { answer: answerOf({ shared: sharedAnswerOf({ connection }), watch: moving?.watch }) }),
  };
}
