/**
 * The composition core: one class running policies in a fixed, load-bearing
 * order (tenant guard, tracing, concurrency limit, reporting, retry). Concurrency
 * sits outside retry — a slot must survive a retry, or a small overload turns persistent.
 */

import { AuthorizationExpiredError } from "@langwatch/authorization";
import { nowInstant } from "@langwatch/time";

import { fn } from "./builder/functions.ts";
import {
  clickhouseRead,
  type ClickHouseReadStatement,
  type MetadataReadStatement,
} from "./builder/read.ts";
import { tenantScope } from "./builder/scope.ts";
import { systemColumns } from "./builder/system-tables.ts";
import { SERVER_METADATA_TABLES } from "./builder/table.ts";
import {
  hasIdBound,
  type IdBound,
  idBoundOf,
  type IdBoundOptions,
  IdIndexRegistry,
  readIdBound,
} from "./idBound.ts";
import type { ShadowSampler } from "./identity/shadowSampler.ts";
import {
  identityOf,
  type IdentityOperation,
  insertIdentityOf,
  SystemIdentityAbsentError,
  type SystemIdentityAbsentErrorFactory,
} from "./identity/statementIdentity.ts";
import {
  refuseBuiltTenantSettingMismatch,
  refuseTenantSettingInText,
  TENANT_IDS_SETTING,
  tenantSettingOf,
} from "./identity/tenantSetting.ts";
import {
  type IdIndexBounds,
  type IdIndexDeclaration,
  idIndexBoundsOf,
  idIndexBoundsStatement,
  type IdIndexLookup,
  type IdIndexSourceLookup,
  idIndexSourceStatement,
  SHARED_CLICKHOUSE_TARGET,
} from "./idIndexFlags.ts";
import {
  coalesceKeyOf,
  DEFAULT_INSERT_COALESCE_MAX_ROWS,
  InsertCoalescer,
} from "./insert-coalescing.ts";
import { markInsertFailure } from "./insertFailure.ts";
import type {
  ClickHouseOverloadErrorFactory,
  ClickHouseStatementAdmission,
} from "./managed-client.ts";
import type { RequestedMutation, TrackedMutation } from "./mutationStatement.ts";
import {
  ClickHouseWritesHeldError,
  OrganizationMoveUnknownError,
} from "./organizationMoveErrors.ts";
import { isMoveFenceRefusal } from "./organizationMoveFence.ts";
import type { OrganizationMoves } from "./organizationMoves.ts";
import { ClickHouseColumns } from "./present-columns.ts";
import type { InsertRequest, QueryDriver, QueryRequest, QueryResult } from "./query.ts";
import { isDriverTimeout, isServerOverload, TRANSIENT_NETWORK_CODES } from "./resilience.ts";
import type { RetryPolicy } from "./retry.ts";
import { byStatementRoute, type StatementRouteKey } from "./routingDriver.ts";
import type { StatementOperation, StatementReporter } from "./statementReporting.ts";
import { ID_BOUND_PARAM_PREFIX, StatementScopeError } from "./statementScopeError.ts";
import { extractQueryType, extractTableName } from "./statementShape.ts";
import {
  type ClickHouseServingServer,
  type ClickHouseTenantPlacement,
  isServedBy,
  placementIdsOf,
  type PrivateRouteVariable,
  type TenantRoute,
  UnknownTenantError,
} from "./tenancy.ts";
import type { TenantGuard } from "./tenantGuard.ts";
import type { QueryTracer, StatementPlace } from "./tracing.ts";
import { TrackedMutations } from "./trackedMutations.ts";

export interface ClickHouseQueryClientOptions {
  /**
   * The system identity (ADR-272): inserts, commands and `SKIP_TENANT_CHECK` statements, and
   * every read while no reader is given. A reader-only process omits it and refuses those by name.
   */
  driver?: QueryDriver | undefined;
  /** The app reader: every other read, carrying its tenant set as `SQL_langwatch_tenant_ids`. */
  readerDriver?: QueryDriver | undefined;
  /**
   * The insert-only writer (ADR-272 Decided 12): inserts in a process given no system driver.
   * Never sent a read, a command or a skip-check statement; ignored beside a system driver.
   */
  writerDriver?: QueryDriver | undefined;
  /** Refuses statements with no tenant predicate unless they set `SKIP_TENANT_CHECK`. */
  tenantGuard: TenantGuard;
  /** Records a span per statement. Omit to record none. */
  tracer?: QueryTracer | undefined;
  /** Bounds statements in flight; refuses as overloaded on a full queue or an outlasted wait. */
  limiter?: ClickHouseStatementAdmission | undefined;
  /**
   * Builds the bound one private organisation's statements run under, once per target, so a
   * private ClickHouse that hangs fills its own slots and never the shared `limiter`'s.
   */
  privateTargetLimiter?: ((input: { target: string }) => ClickHouseStatementAdmission) | undefined;
  /** Retries transient failures. Omit to try exactly once. */
  retries?: RetryPolicy | undefined;
  /** Logs and counts each read and write once its retries settle, cold scans included. */
  reporter?: StatementReporter | undefined;
  /** The routing table's private routes, organization id to endpoint; none by default. */
  privateRoutes?: ReadonlyMap<string, string> | undefined;
  /** Every private route variable this process parsed, usable or not; none by default. */
  privateRouteVariables?: readonly PrivateRouteVariable[] | undefined;
  /** Host name per target (`shared`, or an organisation), for spans; none by default. */
  serverAddresses?: ReadonlyMap<string, string> | undefined;
  /** The organisation a tenant belongs to, from the router's cache; needed once a route exists. */
  organizationOf?: ((tenantId: string) => Promise<string>) | undefined;
  /** The target an organisation's statements land on: its own route's or shared where absent. */
  targetOfOrganization?: ((organizationId: string) => Promise<string>) | undefined;
  /** The server that serves an organisation now; its target's route where absent. */
  servingServerOf?: ((organizationId: string) => Promise<ClickHouseServingServer>) | undefined;
  /** Where a declared tenant set is answered, refusing as the connection does; shared if absent. */
  routeTenantSet?: TenantSetRouting | undefined;
  /** The router's recorded placement and resolved server per tenant; none without a connection. */
  placementOf?: ((tenantId: string) => Promise<ClickHouseTenantPlacement>) | undefined;
  /** Builds the handled refusal for a read whose server stopped answering; raw by default. */
  unavailableErrorFactory?: ClickHouseUnavailableErrorFactory | undefined;
  /** Builds the handled refusal for a read the server refused as overloaded; raw by default. */
  overloadErrorFactory?: ClickHouseOverloadErrorFactory | undefined;
  /** Builds the handled refusal for a system statement in a reader-only process; raw by default. */
  systemIdentityAbsentErrorFactory?: SystemIdentityAbsentErrorFactory | undefined;
  /** Re-runs a share of reader reads under the enforcing identity (ADR-272); none by default. */
  shadowSampler?: ShadowSampler | undefined;
  /**
   * Rows one coalesced async insert carries at most (ADR-187); 0 sends every insert alone.
   * Coalescing needs a limiter: with none, nothing ever waits for a slot.
   */
  insertCoalesceMaxRows?: number | undefined;
  /** The organizations that can move between servers: their writes pass its gate first. */
  moves?: OrganizationMoves | undefined;
  /** The cluster a target (`shared`, or an organisation) names its replicas by; none by default. */
  clusterOf?: ((target: string) => string | undefined) | undefined;
  /** Told when a target of several replicas does not know the name {@link clusterOf} gives. */
  onClusterUnknown?: ((input: { cluster: string; replicas: number }) => void) | undefined;
  /** How long one {@link ClickHouseQueryClient.mutate} waits before it reports one running. */
  mutationWaitMs?: number | undefined;
  /**
   * How long the waits of one write may take together: for a move, a slot, another try and a
   * mutation. For a process that answers callers; absent, each wait has only its own bound.
   */
  writeWaitsWithinMs?: number | undefined;
}

/** Routes a declared tenant set to one server, or refuses it; never falls back to shared. */
export type TenantSetRouting = (input: {
  tenantIds: readonly string[];
  organizationId?: string | undefined;
}) => Promise<TenantRoute>;

/** The handled refusal for a read whose server did not answer once retries ran out. */
export abstract class ClickHouseUnavailableErrorFactory {
  abstract create(input: { cause: Error }): unknown;
}

/**
 * A connection that failed, dropped (`socket hang up` is ECONNRESET) or never answered (the
 * driver's socket timeout), never a server error.
 */
function isConnectionFailure(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  if (isDriverTimeout(error)) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code);
}

const now = (): number => globalThis.performance.now();

/**
 * The two insert failures that wrote no row: a refused connection opened no socket, and a server
 * with no room (202) refuses a statement before it runs. Anything else (a reset, a cancelled
 * query, a timeout) may have written the batch, and a retry in place would write it twice.
 */
function wasRefusedBeforeWriting(error: unknown): boolean {
  if (isServerOverload(error)) return true;
  return (error as { code?: unknown } | null)?.code === "ECONNREFUSED";
}

/** Carries an insert failure past the retry policy untouched, so it is not retried in place. */
class InsertNotRetriedInPlace extends Error {
  constructor(readonly failure: unknown) {
    super("insert not retried in place");
  }
}

/**
 * Carries a read's socket timeout past the retry policy: the attempt already waited the whole
 * request timeout on a connection that never answered, and each retry would hold the slot as long.
 */
class TimeoutNotRetriedInPlace extends Error {
  constructor(readonly failure: Error) {
    super("socket timeout not retried in place");
  }
}

/** One statement bound and the inserts coalescing under it. */
interface StatementSlots {
  limiter: ClickHouseStatementAdmission;
  coalescer: InsertCoalescer<PlacedInsert>;
}

/** An insert with the target its caller was answered; inserts that join one another share it. */
interface PlacedInsert {
  readonly request: InsertRequest;
  readonly rows: InsertRequest["rows"];
  readonly waitsUntil: number | undefined;
  readonly target: string;
}

/** Raw SQL, a statement the typed builder built, or its server-metadata read (ADR-272). */
type StatementOrigin = "raw" | "built" | "metadata";

/** A request on its way to the driver; a built one carries its tables' tenant columns. */
type SentRequest = QueryRequest & { readonly builtTenantColumns?: readonly string[] | undefined };

/** Only a built statement's own tenant columns widen the guard; a raw one is held to TenantId. */
const guardedColumnsOf = ({
  request,
  origin,
}: {
  request: SentRequest;
  origin: StatementOrigin;
}) => (origin === "built" ? request.builtTenantColumns : undefined);

/** A statement the typed builder built, and how `read` sends it. */
type BuiltRead<Row> = {
  statement: ClickHouseReadStatement<Row> | MetadataReadStatement<Row>;
  table?: string | undefined;
  /** Sends an all-tenants or server-metadata statement to this organisation's server. */
  organizationId?: string | undefined;
  /** Sends an all-tenants or server-metadata statement to this tenant's server. */
  tenantId?: string | undefined;
  /** How the statement's `{{idBound}}` marker reads its window, as `query()` takes it. */
  idBound?: IdBoundOptions | undefined;
  /** The read scans every partition on purpose; sent as `SKIP_COLD_SCAN_CHECK`. */
  declaresFullScan?: true | undefined;
  /** A capped read that must not run again when it times out. */
  retryOnTimeout?: false | undefined;
  signal?: QueryRequest["signal"];
};

/** A statement whose target no route names: its lookup was refused, or it was abandoned. */
export const UNRESOLVED_CLICKHOUSE_TARGET = "unresolved";

/** A statement's place, with the router's refusal when it has none. */
interface RoutedPlace extends StatementPlace {
  refusal?: { error: unknown } | undefined;
}

/** One statement as it leaves: the identity's driver, and the request that driver receives. */
interface Sending {
  driver: QueryDriver;
  request: QueryRequest;
}

export class ClickHouseQueryClient {
  private readonly systemDriver: QueryDriver | undefined;
  private readonly readerDriver: QueryDriver | undefined;
  private readonly writerDriver: QueryDriver | undefined;
  private readonly tenantGuard: TenantGuard;
  private readonly tracer: QueryTracer | undefined;
  private readonly limiter: ClickHouseStatementAdmission | undefined;
  private readonly privateTargetLimiter:
    | ((input: { target: string }) => ClickHouseStatementAdmission)
    | undefined;
  private readonly privateTargetSlots = new Map<string, StatementSlots>();
  private readonly retries: RetryPolicy | undefined;
  private readonly reporter: StatementReporter | undefined;
  private readonly routes: ReadonlyMap<string, string>;
  private readonly routeVariables: readonly PrivateRouteVariable[];
  private readonly serverAddresses: ReadonlyMap<string, string>;
  private readonly organizationOf: ((tenantId: string) => Promise<string>) | undefined;
  private readonly targetOfOrganization: (organizationId: string) => Promise<string>;
  private readonly servingServerOf: (organizationId: string) => Promise<ClickHouseServingServer>;
  private readonly routeTenantSet: TenantSetRouting | undefined;
  private readonly placement:
    | ((tenantId: string) => Promise<ClickHouseTenantPlacement>)
    | undefined;
  private readonly columnLists = new Map<string, ClickHouseColumns>();
  private readonly unavailable: ClickHouseUnavailableErrorFactory | undefined;
  private readonly overloaded: ClickHouseOverloadErrorFactory | undefined;
  private readonly systemAbsent: SystemIdentityAbsentErrorFactory | undefined;
  private readonly shadow: ShadowSampler | undefined;
  private readonly idIndexRegistry: IdIndexRegistry;
  private readonly coalescer: InsertCoalescer<PlacedInsert> | undefined;
  private readonly insertCoalesceMaxRows: number;
  private readonly moves: OrganizationMoves | undefined;
  private readonly mutations: TrackedMutations;
  private readonly writeWaitsWithinMs: number | undefined;

  constructor({
    driver,
    readerDriver,
    writerDriver,
    tenantGuard,
    tracer,
    limiter,
    privateTargetLimiter,
    retries,
    reporter,
    privateRoutes,
    privateRouteVariables,
    unavailableErrorFactory,
    overloadErrorFactory,
    systemIdentityAbsentErrorFactory,
    shadowSampler,
    serverAddresses,
    organizationOf,
    targetOfOrganization,
    servingServerOf,
    routeTenantSet,
    placementOf,
    insertCoalesceMaxRows,
    moves,
    clusterOf,
    onClusterUnknown,
    mutationWaitMs,
    writeWaitsWithinMs,
  }: ClickHouseQueryClientOptions) {
    if (driver === undefined && readerDriver === undefined) {
      throw new Error("A ClickHouse client needs a driver for the system or the reader identity.");
    }
    this.systemDriver = driver;
    this.readerDriver = readerDriver;
    this.writerDriver = writerDriver;
    this.tenantGuard = tenantGuard;
    this.tracer = tracer;
    this.limiter = limiter;
    this.privateTargetLimiter = privateTargetLimiter;
    this.retries = retries;
    this.reporter = reporter;
    this.routes = privateRoutes ?? new Map();
    this.routeVariables = privateRouteVariables ?? [];
    this.unavailable = unavailableErrorFactory;
    this.overloaded = overloadErrorFactory;
    this.systemAbsent = systemIdentityAbsentErrorFactory;
    this.shadow = shadowSampler;
    this.serverAddresses = serverAddresses ?? new Map();
    this.organizationOf = organizationOf;
    this.targetOfOrganization =
      targetOfOrganization ??
      (async (organizationId) =>
        this.routes.has(organizationId) ? organizationId : SHARED_CLICKHOUSE_TARGET);
    this.servingServerOf =
      servingServerOf ??
      (async (organizationId) => {
        const url = this.routes.get(await this.organizationTarget(organizationId));
        return url === undefined ? { kind: "shared" } : { kind: "private", url };
      });
    this.routeTenantSet = routeTenantSet;
    this.placement = placementOf;
    this.moves = moves;
    this.writeWaitsWithinMs = writeWaitsWithinMs;
    this.mutations = TrackedMutations.create({
      server: {
        query: (request) => this.query(request),
        sendOnce: (request) => this.commandOnce(request),
        clusterOf: async (tenantId) => clusterOf?.(await this.targetOf({ tenantId })),
        clusterUnknown: onClusterUnknown,
      },
      waitMs: mutationWaitMs,
    });
    this.idIndexRegistry = new IdIndexRegistry(this);
    this.insertCoalesceMaxRows = insertCoalesceMaxRows ?? DEFAULT_INSERT_COALESCE_MAX_ROWS;
    this.coalescer = limiter === undefined ? undefined : this.coalescerUnder(limiter);
  }

  /** Inserts that would wait for one of `limiter`'s slots, joined into one statement (ADR-187). */
  private coalescerUnder(limiter: ClickHouseStatementAdmission): InsertCoalescer<PlacedInsert> {
    return new InsertCoalescer<PlacedInsert>(
      {
        admitsNow: () => limiter.admitsNow("insert"),
        admit: (task, callers, waitsUntil) =>
          limiter.run({ operation: "insert", task, callers, waitsUntil }),
        send: (inserts) => this.sendInsert(coalescedInsert(inserts)),
      },
      this.insertCoalesceMaxRows,
    );
  }

  /**
   * The bound a statement runs under: its private organisation's own, else the shared one. A
   * refused lookup throws as the driver would. An aborted statement gets the shared bound, whose
   * slot refuses it at once.
   */
  private slotsFor({
    request,
    place,
  }: {
    request: Pick<QueryRequest, "signal">;
    place: RoutedPlace;
  }): StatementSlots | undefined {
    if (this.limiter === undefined || this.coalescer === undefined) return undefined;
    const shared = { limiter: this.limiter, coalescer: this.coalescer };
    const build = this.privateTargetLimiter;
    if (build === undefined || this.routes.size === 0) return shared;
    if (request.signal?.aborted === true) return shared;
    if (place.refusal !== undefined) throw place.refusal.error;
    const { target } = place;
    if (target === SHARED_CLICKHOUSE_TARGET) return shared;
    const known = this.privateTargetSlots.get(target);
    if (known !== undefined) return known;
    const limiter = build({ target });
    const slots = { limiter, coalescer: this.coalescerUnder(limiter) };
    this.privateTargetSlots.set(target, slots);
    return slots;
  }

  /**
   * Where a statement goes, for its slot, its metrics and its span. The router keeps its answers,
   * and is not asked for an aborted statement or while no private route exists.
   */
  private async placeOf(
    request: StatementRouteKey & Pick<QueryRequest, "signal">,
  ): Promise<RoutedPlace> {
    if (this.routes.size > 0 && request.signal?.aborted === true) {
      return { target: UNRESOLVED_CLICKHOUSE_TARGET };
    }
    try {
      const target = await this.statementTarget(request);
      return { target, serverAddress: this.serverAddresses.get(target) };
    } catch (error) {
      return { target: UNRESOLVED_CLICKHOUSE_TARGET, refusal: { error } };
    }
  }

  /** The target a statement lands on, by the routing driver's own order (`byStatementRoute`). */
  private statementTarget(request: StatementRouteKey): Promise<string> {
    return byStatementRoute<Promise<string>>({
      request,
      // Only the bound is chosen here, from the system's routes: the identity that sends the
      // statement refuses a route it lacks by its own table, so another's gap refuses nothing.
      tenantSet: ({ tenantIds, organizationId }) => {
        if (organizationId !== undefined) return this.organizationTarget(organizationId);
        const [first] = tenantIds;
        return first === undefined
          ? Promise.resolve(SHARED_CLICKHOUSE_TARGET)
          : this.targetOf({ tenantId: first });
      },
      organization: (organizationId) => this.organizationTarget(organizationId),
      shared: () => Promise.resolve(SHARED_CLICKHOUSE_TARGET),
      tenant: (tenantId) => this.targetOf({ tenantId }),
    });
  }

  /**
   * Declares id indexes once, at composition: from then on a statement's `{{idBound}}` marker
   * over one of them is bounded by it, and its readiness is checked on every target.
   */
  declareIdIndexes({ indexes }: { indexes: readonly IdIndexDeclaration[] }): void {
    this.idIndexRegistry.declare({ indexes });
  }

  /** The declared id indexes and their readiness, for the fenced reader and the fill. */
  idIndexes(): IdIndexRegistry {
    return this.idIndexRegistry;
  }

  /**
   * The target a tenant's statements land on: `"shared"`, with no I/O while no private route
   * exists, else its organisation when that has a route. Keys an owner's id-index readiness.
   */
  async targetOf({ tenantId }: { tenantId: string }): Promise<string> {
    if (this.routes.size === 0) return SHARED_CLICKHOUSE_TARGET;
    if (this.organizationOf === undefined) {
      throw new Error("A client with private routes cannot name a tenant's target without them.");
    }
    return this.targetOfOrganization(await this.organizationOf(tenantId));
  }

  /** With no private route there is nothing to look up. */
  private async organizationTarget(organizationId: string): Promise<string> {
    if (this.routes.size === 0) return SHARED_CLICKHOUSE_TARGET;
    return this.targetOfOrganization(organizationId);
  }

  /** The router's whole decision for a tenant, for a gate that refuses where its parts disagree. */
  async placementOf({ tenantId }: { tenantId: string }): Promise<ClickHouseTenantPlacement> {
    if (this.placement === undefined) {
      throw new Error("A client built without its connection cannot name a tenant's placement.");
    }
    return this.placement(tenantId);
  }

  /**
   * Where a declared tenant set's statements land, for a caller that dials its own identity.
   * Unlike {@link targetOf}, a recorded private organisation with no route is refused, not shared.
   */
  routeOfTenantSet({
    tenantIds,
    organizationId,
  }: {
    tenantIds: readonly string[];
    organizationId?: string | undefined;
  }): Promise<TenantRoute> {
    if (this.routeTenantSet === undefined) return Promise.resolve({ kind: "shared" });
    return this.routeTenantSet({ tenantIds, organizationId });
  }

  /**
   * One point read of an id index: for one tenant, or for a declared tenant set (a fenced
   * read's own and shared projects), so a shared grant's ids are found too.
   */
  async indexBounds({
    tenantId,
    tenantIds,
    ...lookup
  }: IdIndexLookup & {
    tenantId: string;
    tenantIds?: readonly string[] | undefined;
  }): Promise<IdIndexBounds> {
    const rows = await this.pointRead({
      tenantId,
      tenantIds,
      table: lookup.index,
      statementOf: (tenantPredicate) => idIndexBoundsStatement({ ...lookup, tenantPredicate }),
    });
    return idIndexBoundsOf({ rows });
  }

  /** Whether an id index's source holds a row of the id inside the window, by key alone. */
  private async sourceHoldsRow({
    request,
    ...lookup
  }: IdIndexSourceLookup & { request: SentRequest }): Promise<boolean> {
    const rows = await this.pointRead({
      tenantId: request.tenantId,
      tenantIds: request.tenantIds,
      controls: request,
      table: lookup.source,
      statementOf: (tenantPredicate) => idIndexSourceStatement({ ...lookup, tenantPredicate }),
    });
    return rows.length > 0;
  }

  /** One small lookup by key, on one thread: starting more costs more CPU than the read. */
  private async pointRead({
    tenantId,
    tenantIds,
    controls = {},
    table,
    statementOf,
  }: {
    tenantId: string;
    tenantIds: readonly string[] | undefined;
    /** The limits and the cancellation of the read this lookup stands in for. */
    controls?: Pick<SentRequest, "settings" | "signal" | "retryOnTimeout">;
    table: string;
    statementOf: (tenantPredicate: string) => { sql: string; params: Record<string, unknown> };
  }): Promise<unknown[]> {
    const tenantsParam = `${ID_BOUND_PARAM_PREFIX}_tenants`;
    const { sql, params } = statementOf(
      tenantIds === undefined
        ? "TenantId = {tenantId:String}"
        : `TenantId IN ({${tenantsParam}:Array(String)})`,
    );
    const result = await this.statement<unknown>({
      tenantId,
      ...(tenantIds === undefined ? {} : { tenantIds }),
      sql,
      params: {
        ...params,
        ...(tenantIds === undefined ? { tenantId } : { [tenantsParam]: [...tenantIds] }),
      },
      table,
      settings: { ...controls.settings, max_threads: 1 },
      signal: controls.signal,
      retryOnTimeout: controls.retryOnTimeout,
    });
    return result.rows;
  }

  /**
   * The organizations and placements this client routes to a private endpoint. A
   * deployment fact a peer reads (cohort exclusion) without declaring the env family again.
   */
  privateRoutes(): ReadonlyMap<string, string> {
    return this.routes;
  }

  /** What a read over several servers compares before and after it (`OrganizationMoves.mark`). */
  moveMark(): string | null {
    return this.moves === undefined ? "" : this.moves.mark();
  }

  /** The placements this client can reach: databases that many organizations share (ADR-293). */
  placements(): readonly string[] {
    return placementIdsOf({ routes: this.routes });
  }

  /**
   * The server that serves each of these organizations now: the one answer to "whose data is on
   * this server" for a read that spans organizations. Rows left elsewhere by moving do not count.
   */
  async servingServersOf({
    organizationIds,
  }: {
    organizationIds: Iterable<string>;
  }): Promise<Map<string, ClickHouseServingServer>> {
    const serving = [...new Set(organizationIds)].map(
      async (id) => [id, await this.servingServerOf(id)] as const,
    );
    return new Map(await Promise.all(serving));
  }

  /** The same for tenants; one that names no project or organization any more is left out. */
  async servingServersOfTenants({
    tenantIds,
  }: {
    tenantIds: Iterable<string>;
  }): Promise<Map<string, ClickHouseServingServer>> {
    const { organizationOf } = this;
    if (organizationOf === undefined) {
      throw new Error("A client without a tenant directory cannot name the server of a tenant.");
    }
    const found = await Promise.all(
      [...new Set(tenantIds)].map(async (tenantId) => {
        try {
          return [{ tenantId, organizationId: await organizationOf(tenantId) }];
        } catch (error) {
          if (error instanceof UnknownTenantError) return [];
          throw error;
        }
      }),
    );
    const owners = found.flat();
    const servers = await this.servingServersOf({
      organizationIds: owners.map(({ organizationId }) => organizationId),
    });
    return new Map(
      owners.flatMap(({ tenantId, organizationId }) => {
        const server = servers.get(organizationId);
        return server === undefined ? [] : [[tenantId, server] as const];
      }),
    );
  }

  /** Which of these organizations the server at `url`, or the shared one, does not serve now. */
  async organizationsElsewhere({
    organizationIds,
    url,
  }: {
    organizationIds: readonly string[];
    url: string | undefined;
  }): Promise<string[]> {
    const servers = await this.servingServersOf({ organizationIds });
    return organizationIds.filter((id) => !isServedBy({ server: servers.get(id), url }));
  }

  /** Each private route variable by name and label, and whether it parsed; never its value. */
  privateRouteVariables(): readonly PrivateRouteVariable[] {
    return this.routeVariables;
  }

  /**
   * The column list of the target `tenantId` routes to, for a read naming a column a pending
   * ClickHouse step adds (NO-HOLDS, ARCHITECTURE.md section 7). Kept per tenant, since only the
   * driver knows a tenant's target; each list refreshes on the helper's own interval.
   */
  columns({ tenantId }: { tenantId: string }): ClickHouseColumns {
    const known = this.columnLists.get(tenantId);
    if (known !== undefined) return known;
    const statement = clickhouseRead({
      scope: tenantScope.serverMetadata({
        reason: "the schema's column list, which no tenant owns",
      }),
    })
      .from(systemColumns)
      .select({ table: systemColumns.table, name: systemColumns.name })
      .where(({ eq }) => eq(systemColumns.database, fn.currentDatabase()))
      .build();
    const columns = ClickHouseColumns.over({
      read: async () => (await this.read({ statement, table: "system.columns", tenantId })).rows,
    });
    this.columnLists.set(tenantId, columns);
    return columns;
  }

  /**
   * Runs one statement under every policy this client was given; a statement carrying an
   * `{{idBound}}` marker runs once per window its id index read takes, each under every policy.
   */
  async query<Row>(request: QueryRequest): Promise<QueryResult<Row>> {
    return this.boundedOrPlain<Row>({ request, origin: "raw" });
  }

  /** A statement carrying an `{{idBound}}` marker runs per window; any other runs once. */
  private async boundedOrPlain<Row>({
    request,
    origin,
  }: {
    request: SentRequest;
    origin: StatementOrigin;
  }): Promise<QueryResult<Row>> {
    await this.assertServerKnown(request);
    const bound = hasIdBound(request)
      ? idBoundOf({
          sql: request.sql,
          params: request.params ?? {},
          registry: this.idIndexRegistry,
          openEnded: request.idBound?.openEnded,
        })
      : null;
    if (bound !== null) return this.boundedQuery<Row>({ request, bound, origin });
    return this.statement<Row>(request, origin);
  }

  /**
   * Runs one statement the typed builder built, on the identity it names and with its own
   * settings. A reader statement routes by its route tenant, its tenant setting must be exactly
   * its tenant set, and a braided proof's expiry refuses it and caps its time limit, as the fence.
   */
  async read<Row>(built: BuiltRead<Row>): Promise<QueryResult<Row>> {
    const { request, origin, expiresAt } = this.builtRequestOf(built);
    if (origin === "metadata") return this.statement<Row>(request, origin);
    const result = await this.boundedOrPlain<Row>({ request, origin });
    // A slow statement or a retry may outlast the proof: its rows are refused, never released.
    refuseExpired({ expiresAt });
    return result;
  }

  /**
   * Streams one read batch by batch (replay's event reads), on the identity, tenant setting and
   * guard `query` gives it. The slot and retries do not apply: the reader sets how long it runs
   * and a retried stream would repeat rows. A driver that cannot stream answers it as one batch.
   */
  async *stream<Row>(request: QueryRequest): AsyncGenerator<Row[]> {
    // A bounded read expands its marker per window, so it is answered whole, as one batch.
    const sending = hasIdBound(request)
      ? null
      : this.checkedSending({ operation: "stream", request, origin: "raw" });
    if (sending?.driver.stream === undefined) {
      yield (await this.query<Row>(request)).rows;
      return;
    }
    await this.assertServerKnown(request);
    yield* sending.driver.stream<Row>(sending.request);
  }

  /** Refuses a read while this process cannot know which server serves its organization. */
  private async assertServerKnown(request: SentRequest): Promise<void> {
    const { moves, organizationOf } = this;
    if (moves === undefined || organizationOf === undefined) return;
    try {
      await moves.assertReadable({ request, organizationOf });
    } catch (error) {
      const refuses = error instanceof OrganizationMoveUnknownError;
      if (!refuses || this.unavailable === undefined) throw error;
      throw this.unavailable.create({ cause: error });
    }
  }

  /** The request a built statement leaves as, refused first when its proof has expired. */
  private builtRequestOf<Row>({
    statement,
    table,
    organizationId,
    tenantId,
    idBound,
    declaresFullScan,
    retryOnTimeout,
    signal,
  }: BuiltRead<Row>): {
    request: SentRequest;
    origin: StatementOrigin;
    expiresAt: number | undefined;
  } {
    const sent = {
      sql: statement.sql,
      params: { ...statement.params },
      table,
      signal,
      ...(idBound === undefined ? {} : { idBound }),
      ...(declaresFullScan === true ? { SKIP_COLD_SCAN_CHECK: true as const } : {}),
      ...(retryOnTimeout === false ? { retryOnTimeout: false as const } : {}),
    };
    if (statement.kind === "metadata") {
      refuseMetadataOutsideAllowList({ sql: statement.sql });
      return {
        request: {
          ...sent,
          tenantId: tenantId ?? "",
          ...(organizationId === undefined ? {} : { organizationId }),
          settings: { ...statement.settings },
        },
        origin: "metadata",
        expiresAt: undefined,
      };
    }
    if (statement.identity === "system") {
      return {
        request: {
          ...sent,
          // Only the route: an all-tenants statement is never checked against a tenant.
          tenantId: tenantId ?? "",
          ...(organizationId === undefined ? {} : { organizationId }),
          settings: { ...statement.settings },
          // An all-tenants scope, built only with its reason (`tenantScope.allTenants`).
          SKIP_TENANT_CHECK: true,
        },
        origin: "built",
        expiresAt: undefined,
      };
    }
    refuseExpired({ expiresAt: statement.expiresAt });
    return {
      request: {
        ...sent,
        tenantId: statement.tenantId,
        tenantIds: statement.tenantIds,
        builtTenantColumns: statement.tenantColumns,
        settings: settingsWithinExpiry({
          settings: { ...statement.settings },
          expiresAt: statement.expiresAt,
        }),
      },
      origin: "built",
      expiresAt: statement.expiresAt,
    };
  }

  /** A statement bounded by its id index, each attempt run as its own statement. */
  private async boundedQuery<Row>({
    request,
    bound,
    origin,
  }: {
    request: SentRequest;
    bound: IdBound;
    origin: StatementOrigin;
  }): Promise<QueryResult<Row>> {
    const { tenantId } = request;
    const rows = await readIdBound<Row>({
      bound,
      tenantId,
      registry: this.idIndexRegistry,
      targetOf: () => this.targetOf({ tenantId }),
      indexBounds: (lookup) =>
        this.indexBounds({ tenantId, tenantIds: request.tenantIds, ...lookup }),
      holdsRow: (lookup) => this.sourceHoldsRow({ request, ...lookup }),
      options: request.idBound,
      run: async ({ sql, params }) =>
        (await this.statement<Row>({ ...request, sql, params }, origin)).rows,
    });
    return { rows };
  }

  /**
   * Runs one statement under every policy this client was given, top to
   * bottom per the class order. Each step is a plain call rather than a
   * wrap, so an absent policy is a skipped line, not a hole in a chain.
   */
  private async statement<Row>(
    request: SentRequest,
    origin: StatementOrigin = "raw",
  ): Promise<QueryResult<Row>> {
    const sending = this.checkedSending({ operation: "read", request, origin });

    const withRetries = () =>
      this.retriedUnlessTimedOut({
        request: sending.request,
        run: () => sending.driver.execute<Row>(sending.request),
      });

    const params = {
      query: request.sql,
      query_params: request.params,
      table: request.table,
      SKIP_COLD_SCAN_CHECK: request.SKIP_COLD_SCAN_CHECK,
    };
    const place = await this.placeOf(request);
    const { target } = place;
    const withReport = () =>
      this.reported({ operation: "query", target, params, task: withRetries });

    // The slot wraps the retries, so it is held for the whole statement.
    const withSlot = async (): Promise<QueryResult<Row>> => {
      const slots = await this.slotsReported({ request, place, operation: "query", params });
      if (slots === undefined) return withReport();
      return slots.limiter.run({
        operation: "query",
        task: withReport,
        signal: request.signal,
        waitsUntil: request.waitsUntil,
      });
    };

    try {
      const result = await (this.tracer === undefined
        ? withSlot()
        : this.tracer.trace({ request: sending.request, place, task: withSlot }));
      if (sending.driver === this.readerDriver && origin !== "metadata") {
        void this.shadow?.observe({ request: sending.request, returned: result.rows.length });
      }
      return result;
    } catch (error) {
      if (this.overloaded !== undefined && isServerOverload(error)) {
        throw this.overloaded.create({ cause: error });
      }
      const unanswered =
        isConnectionFailure(error) || error instanceof OrganizationMoveUnknownError;
      if (this.unavailable === undefined || !unanswered) throw error;
      throw this.unavailable.create({ cause: error });
    }
  }

  /** The checks every read and stream passes before it leaves, then the identity it leaves on. */
  private checkedSending({
    operation,
    request,
    origin,
  }: {
    operation: "read" | "stream";
    request: SentRequest;
    origin: StatementOrigin;
  }): Sending {
    // A metadata read names only allow-listed system tables (checked in `read`), no tenant rows.
    if (origin !== "metadata") {
      this.tenantGuard.assert(request, { tenantColumns: guardedColumnsOf({ request, origin }) });
    }
    refuseUnexpandedIdBound({ request });
    return this.sendingOf({ operation, request, origin });
  }

  /**
   * Run a statement that answers no rows, under every policy this client was
   * given. Same order, same reasons as {@link query}.
   */
  async command(request: QueryRequest): Promise<void> {
    this.tenantGuard.assert(request);
    refuseUnexpandedIdBound({ request });
    return this.whereWritten({ request, run: (each) => this.commandNow(each) });
  }

  /**
   * Runs mutations that can outlast a request: each is sent once, whoever asks and however often,
   * and `ClickHouseMutationRunningError` says when to ask again while one still runs.
   */
  mutate(input: { mutations: readonly TrackedMutation[] }): Promise<void> {
    return this.mutations.run({ ...input, waitsUntil: this.waitsUntil() });
  }

  /** {@link mutate}, sent once per request: a row it stores again afterwards stays. */
  mutateOnce(input: { mutations: readonly RequestedMutation[] }): Promise<void> {
    return this.mutations.runOnce({ ...input, waitsUntil: this.waitsUntil() });
  }

  /** Sends the mutations of rows the caller has just stored, and does not wait for them. */
  sendMutations(input: { mutations: readonly TrackedMutation[] }): Promise<void> {
    return this.mutations.sendAll({ ...input, waitsUntil: this.waitsUntil() });
  }

  /** Sends nothing, and throws as {@link mutate} while what {@link mutateOnce} sent still runs. */
  settleMutations(input: { mutations: readonly RequestedMutation[] }): Promise<void> {
    return this.mutations.settle({ ...input, waitsUntil: this.waitsUntil() });
  }

  /** When the waits of a write that begins now end; undefined where each has its own bound. */
  private waitsUntil(): number | undefined {
    return this.writeWaitsWithinMs === undefined ? undefined : now() + this.writeWaitsWithinMs;
  }

  /** {@link command} with no retry in place, for a statement that must not run twice. */
  private async commandOnce(request: QueryRequest): Promise<void> {
    this.tenantGuard.assert(request);
    return this.whereWritten({ request, run: (each) => this.commandNow(each, { once: true }) });
  }

  private async commandNow(
    request: QueryRequest,
    { once = false }: { once?: boolean } = {},
  ): Promise<void> {
    const sending = this.sendingOf({ operation: "command", request });

    const send = () => sending.driver.command(sending.request);
    const withRetries = () =>
      once ? send() : this.retriedUnlessTimedOut({ request: sending.request, run: send });

    // The driver's own error reaches the caller: the id-index fill halves its batch on a timeout.
    const place = await this.placeOf(request);
    const withSlot = async (): Promise<void> => {
      const slots = this.slotsFor({ request, place });
      if (slots === undefined) return withRetries();
      await slots.limiter.run({
        operation: "command",
        task: withRetries,
        signal: request.signal,
        waitsUntil: request.waitsUntil,
      });
    };
    if (this.tracer === undefined) return withSlot();
    return this.tracer.traceWrite({
      operation: "command",
      write: request,
      place,
      task: withSlot,
    });
  }

  /**
   * One statement under the retry policy, except a socket timeout: that attempt already waited
   * the whole request timeout on a connection that never answered, so it is the answer.
   */
  private async retriedUnlessTimedOut<T>({
    request,
    run,
  }: {
    request: QueryRequest;
    run: () => Promise<T>;
  }): Promise<T> {
    const runOnce = async (): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        throw error instanceof Error && isDriverTimeout(error)
          ? new TimeoutNotRetriedInPlace(error)
          : error;
      }
    };
    try {
      return await (this.retries === undefined
        ? runOnce()
        : this.retries.run(runOnce, { signal: request.signal, request }));
    } catch (error) {
      throw error instanceof TimeoutNotRetriedInPlace ? error.failure : error;
    }
  }

  /**
   * Writes one batch under every policy, in {@link query}'s order. Retried in place only when
   * the connection was refused before anything was sent; other failures go to the caller.
   * Spec: specs/background/worker-graceful-shutdown.feature
   */
  async insert(request: InsertRequest): Promise<void> {
    this.tenantGuard.assertInsert(request);
    this.inserterFor({ table: request.table });
    if (request.rows.length === 0) return;
    return this.whereWritten({ request, run: (each) => this.insertNow(each) });
  }

  /**
   * Runs a write under the one limit of its waits. One that no server took, held by a move or
   * refused by a full server, ends in a caller's request as the overload refusal: try again.
   */
  private async whereWritten<Request extends InsertRequest | QueryRequest>({
    request,
    run,
  }: {
    request: Request;
    run: (request: Request) => Promise<void>;
  }): Promise<void> {
    const waitsUntil = request.waitsUntil ?? this.waitsUntil();
    const limited = waitsUntil === undefined ? request : { ...request, waitsUntil };
    try {
      await this.whereServed({ request: limited, run });
    } catch (error) {
      if (this.overloaded === undefined || !this.refusesCaller(error)) throw error;
      throw this.overloaded.create({ cause: error });
    }
  }

  /** Whether a failed write was not stored and its caller, who waits for it, may send it again. */
  private refusesCaller(error: unknown): boolean {
    if (error instanceof ClickHouseWritesHeldError) return this.moves?.waitsForCallers() === true;
    return this.writeWaitsWithinMs !== undefined && isServerOverload(error);
  }

  /** Runs a write where its organization's writes go now; one held waits before it takes a slot. */
  private async whereServed<Request extends InsertRequest | QueryRequest>({
    request,
    run,
  }: {
    request: Request;
    run: (request: Request) => Promise<void>;
  }): Promise<void> {
    const { moves, organizationOf, targetOfOrganization: targetOf } = this;
    if (moves === undefined || organizationOf === undefined) return run(request);
    await moves.write({ request, organizationOf, targetOf, run });
  }

  private async insertNow(request: InsertRequest): Promise<void> {
    const place = await this.placeOf(request);
    const task = () => this.admittedInsert({ request, place });
    if (this.tracer === undefined) return task();
    const { tenantId, table, rows, SKIP_TENANT_CHECK } = request;
    return this.tracer.traceWrite({
      operation: "insert",
      write: {
        tenantId,
        table,
        rowCount: rows.length,
        ...(SKIP_TENANT_CHECK === undefined ? {} : { SKIP_TENANT_CHECK }),
      },
      place,
      task,
    });
  }

  /** One insert under its slot, alone or in the statement it joined. */
  private async admittedInsert({
    request,
    place,
  }: {
    request: InsertRequest;
    place: RoutedPlace;
  }): Promise<void> {
    // An async insert that would wait for a slot joins others of its route and table (ADR-187).
    const slots = await this.slotsReported({
      request,
      place,
      operation: "insert",
      params: { table: request.table },
    });
    const { rows, waitsUntil } = request;
    const insert = { request, rows, waitsUntil, target: place.target };
    const coalesced = slots?.coalescer.submit(insert, coalesceKeyOf(request));
    if (coalesced !== undefined && coalesced !== null) return coalesced;
    return this.insertAlone(insert, slots?.limiter);
  }

  /** One insert in a statement of its own, under its own slot. */
  private async insertAlone(
    insert: PlacedInsert,
    limiter: ClickHouseStatementAdmission | undefined,
  ): Promise<void> {
    if (limiter === undefined) return this.sendInsert(insert);
    await limiter.run({
      operation: "insert",
      task: () => this.sendInsert(insert),
      signal: insert.request.signal,
      waitsUntil: insert.waitsUntil,
    });
  }

  /** One insert statement under the slot already held: retried only when refused, and reported. */
  private sendInsert({ request, target }: PlacedInsert): Promise<void> {
    const driver = this.inserterFor({ table: request.table });
    const runOnce = () => driver.insert(request);
    const refusedOnly = async (): Promise<void> => {
      try {
        await runOnce();
      } catch (error) {
        if (wasRefusedBeforeWriting(error)) throw error;
        throw new InsertNotRetriedInPlace(error);
      }
    };
    const withRetries = async (): Promise<void> => {
      if (this.retries === undefined) return runOnce();
      try {
        await this.retries.run(refusedOnly, {
          signal: request.signal,
          request: {
            tenantId: request.tenantId,
            sql: `INSERT INTO ${request.table}`,
            table: request.table,
            kind: "write",
            waitsUntil: request.waitsUntil,
          },
        });
      } catch (error) {
        throw error instanceof InsertNotRetriedInPlace ? error.failure : error;
      }
    };
    const marked = async (): Promise<void> => {
      try {
        await withRetries();
      } catch (error) {
        markInsertFailure(error);
        throw error;
      }
    };
    return this.reported({
      operation: "insert",
      target,
      params: { table: request.table },
      task: marked,
      moveName: request.writeDatabase ?? request.writeRole,
    });
  }

  /** The statement's bound; a refused route lookup is reported as the driver's refusal was. */
  private async slotsReported({
    request,
    place,
    operation,
    params,
  }: {
    request: Pick<QueryRequest, "signal">;
    place: RoutedPlace;
    operation: StatementOperation;
    params: Record<string, unknown>;
  }): Promise<StatementSlots | undefined> {
    try {
      return this.slotsFor({ request, place });
    } catch (error) {
      const { target } = place;
      return this.reported({ operation, target, params, task: () => Promise.reject(error) });
    }
  }

  /**
   * The identity a statement leaves on (ADR-272). A raw tenant read goes as the reader with the
   * tenant set computed here; a built one keeps its own. With no reader, a raw or built read keeps
   * the one credential and sends no setting, as before the reader.
   */
  private sendingOf({
    operation,
    request,
    origin = "raw",
  }: {
    operation: Exclude<IdentityOperation, "insert">;
    request: QueryRequest;
    origin?: StatementOrigin;
  }): Sending {
    refuseTenantSettingInText({ request });
    if (origin === "metadata") {
      // The reader, with no tenant setting: the system tables it names carry no tenant rows.
      return {
        driver: this.readerDriver ?? this.systemFor({ operation, table: request.table }),
        request,
      };
    }
    const skipsTenantCheck = request.SKIP_TENANT_CHECK === true;
    if (identityOf({ operation, skipsTenantCheck }) === "system") {
      return { driver: this.systemFor({ operation, table: request.table }), request };
    }
    if (origin === "built") {
      refuseBuiltTenantSettingMismatch({ request });
      if (this.readerDriver !== undefined) return { driver: this.readerDriver, request };
      const { [TENANT_IDS_SETTING]: _sentOnlyToTheReader, ...settings } = request.settings ?? {};
      return {
        driver: this.systemFor({ operation, table: request.table }),
        request: { ...request, settings },
      };
    }
    const tenants = tenantSettingOf({ request });
    if (this.readerDriver === undefined) {
      return { driver: this.systemFor({ operation, table: request.table }), request };
    }
    return {
      driver: this.readerDriver,
      request: { ...request, settings: { ...request.settings, [TENANT_IDS_SETTING]: tenants } },
    };
  }

  /** The driver an insert leaves on: the system's, else the writer's, else the refusal. */
  private inserterFor({ table }: { table: string }): QueryDriver {
    const identity = insertIdentityOf({
      holdsSystem: this.systemDriver !== undefined,
      holdsWriter: this.writerDriver !== undefined,
    });
    if (identity === "writer" && this.writerDriver !== undefined) return this.writerDriver;
    return this.systemFor({ operation: "insert", table });
  }

  /** The system identity's driver, or the refusal of a process that holds none. */
  private systemFor({
    operation,
    table,
  }: {
    operation: IdentityOperation;
    table: string | undefined;
  }): QueryDriver {
    if (this.systemDriver !== undefined) return this.systemDriver;
    throw (
      this.systemAbsent?.create({ operation, table }) ??
      new SystemIdentityAbsentError(operation, table)
    );
  }

  /** One statement's outcome, reported the way the vendor client policy reports it. */
  private async reported<T>({
    operation,
    target,
    params,
    task,
    moveName,
  }: {
    operation: StatementOperation;
    target: string;
    params: Record<string, unknown>;
    task: () => Promise<T>;
    /** The move's database or role of a write: its refusal once dropped is a wait, no failure. */
    moveName?: string | undefined;
  }): Promise<T> {
    const reporter = this.reporter;
    if (reporter === undefined) return task();

    const queryType = operation === "insert" ? "INSERT" : extractQueryType(params);
    const table = extractTableName(params);
    const start = now();
    try {
      const result = await task();
      const durationMs = now() - start;
      reporter.success({ operation, durationMs, params });
      reporter.outcome({ queryType, table, target, durationMs, outcome: "success" });
      return result;
    } catch (error) {
      if (moveName !== undefined && isMoveFenceRefusal({ error, name: moveName })) {
        throw error;
      }
      const durationMs = now() - start;
      reporter.failure({ operation, target, error, durationMs, params });
      reporter.outcome({ queryType, table, target, durationMs, outcome: "error" });
      throw error;
    }
  }
}

/**
 * One statement carrying every request's rows. They share a coalescing key, so the route, the
 * tenant set and the settings are the first's; each request passed the tenant guard on its own.
 */
function coalescedInsert(inserts: readonly PlacedInsert[]): PlacedInsert {
  const [first, ...rest] = inserts;
  if (first === undefined) throw new Error("A coalesced insert carries at least one request.");
  if (rest.length === 0) return first;
  const rows = inserts.flatMap((insert) => insert.rows);
  return { ...first, rows, request: { ...first.request, rows } };
}

/** A braided proof that has expired authorises nothing, before its read or after it. */
function refuseExpired({ expiresAt }: { expiresAt: number | undefined }): void {
  if (expiresAt !== undefined && expiresAt <= nowInstant().epochMilliseconds) {
    throw new AuthorizationExpiredError(expiresAt);
  }
}

/** `max_execution_time` cut to the proof's remaining whole seconds; at least one, as 0 is none. */
function settingsWithinExpiry({
  settings,
  expiresAt,
}: {
  settings: Record<string, string | number>;
  expiresAt: number | undefined;
}): Record<string, string | number> {
  if (expiresAt === undefined) return settings;
  const remaining = Math.max(1, Math.ceil((expiresAt - nowInstant().epochMilliseconds) / 1000));
  const asked = Number(settings.max_execution_time ?? 0);
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, remaining) : remaining;
  return { ...settings, max_execution_time: limit };
}

/** Every table a metadata statement's text names is on the allow-list, whoever built it. */
function refuseMetadataOutsideAllowList({ sql }: { sql: string }): void {
  const allowed: ReadonlySet<string> = new Set(SERVER_METADATA_TABLES);
  for (const [, table] of sql.matchAll(METADATA_TABLE_REFERENCE)) {
    if (table === undefined || !allowed.has(table.toLowerCase())) {
      throw new MetadataTableRefusedError(table ?? "unknown");
    }
  }
}

/** A server-metadata statement naming a table off the allow-list; never sent. */
export class MetadataTableRefusedError extends Error {
  readonly code = "clickhouse_metadata_table_refused";

  constructor(readonly table: string) {
    super(
      `A server-metadata read names "${table}", which is not an allow-listed system table; only ` +
        `${SERVER_METADATA_TABLES.join(", ")} may be read without a tenant.`,
    );
    this.name = "MetadataTableRefusedError";
  }
}

const METADATA_TABLE_REFERENCE = /\b(?:FROM|JOIN)\s+`?([\w.]+)`?/gi;

/** The last check before a statement leaves: an unexpanded marker never reaches the server. */
function refuseUnexpandedIdBound({ request }: { request: QueryRequest }): void {
  if (hasIdBound(request)) throw new StatementScopeError({ kind: "unexpanded-id-bound" });
}
