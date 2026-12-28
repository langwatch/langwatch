/**
 * Fail-closed tenant routing: a wrong route is a data-leak bug, not a
 * performance one, so every unknown is an error — never a silent fallback
 * to shared, which is where a mistake is least visible.
 */

/** Where a tenant's statements go; a private route's id is an organization or a placement. */
export type TenantRoute =
  | { kind: "shared" }
  | { kind: "private"; organizationId: string; url: string };

/** Raised when a tenant cannot be resolved. Never fall back on this. */
export class UnknownTenantError extends Error {
  constructor(public readonly tenantId: string) {
    super(
      `Cannot route ClickHouse statement: tenant "${tenantId}" has no known organisation. ` +
        "Refusing to fall back to the shared instance, which would read or write another tenant's data.",
    );
    this.name = "UnknownTenantError";
  }
}

/** Raised when two env vars claim the same organisation. */
export class DuplicateRouteError extends Error {
  constructor({
    organizationId,
    first,
    second,
  }: {
    organizationId: string;
    first: string;
    second: string;
  }) {
    super(
      `Two ClickHouse routes are configured for organisation "${organizationId}" ("${first}" and "${second}"). ` +
        "Refusing to guess which instance holds their data.",
    );
    this.name = "DuplicateRouteError";
  }
}

/** `CLICKHOUSE_URL__<label>__<organizationId>=<url>`; the label is for humans. */
export const PRIVATE_ROUTE_ENV_PREFIX = "CLICKHOUSE_URL__";

/**
 * `CLICKHOUSE_STAGED_URL__<label>__<organizationId>=<url>`: a server being filled before cut-over.
 * Migrations, LangWatchQL provisioning and the organization copy reach it; routing never does.
 */
export const STAGED_ROUTE_ENV_PREFIX = "CLICKHOUSE_STAGED_URL__";

/**
 * `CLICKHOUSE_RETIRED_URL__<label>__<organizationId>=<url>`: a server the organization moved back
 * from. Nothing routes to it: the stores read its name to serve the organization from shared,
 * and the organization copy reads its URL to catch shared up after the flip back.
 */
export const RETIRED_ROUTE_ENV_PREFIX = "CLICKHOUSE_RETIRED_URL__";

/**
 * Starts the id of a placement: one database that many organizations share, away from the shared
 * server. It is routed as an organization is, `CLICKHOUSE_URL__<name>__placement_<name>`, and
 * `Organization.privateClickHouseLabel` stores the id for each organization on it (ADR-293).
 */
export const PLACEMENT_ID_PREFIX = "placement_";

/** Whether a route's id names a placement and not one organization. */
export function isPlacementId(id: string): boolean {
  return id.startsWith(PLACEMENT_ID_PREFIX);
}

/** The placements among the routed ids, in order of name. */
export function placementIdsOf({ routes }: { routes: ReadonlyMap<string, string> }): string[] {
  return [...routes.keys()].filter(isPlacementId).toSorted();
}

/** One private server and the routed ids that name it; the first one reaches it. */
export type PrivateClickHouseServer = Readonly<{
  url: string;
  routedIds: readonly [string, ...string[]];
}>;

/** Each private server once: two routes with one URL are one server. */
export function privateServersOf({
  routes,
}: {
  routes: ReadonlyMap<string, string>;
}): PrivateClickHouseServer[] {
  const idsByUrl = new Map<string, [string, ...string[]]>();
  for (const [routedId, url] of routes) {
    const known = idsByUrl.get(url);
    if (known) known.push(routedId);
    else idsByUrl.set(url, [routedId]);
  }
  return [...idsByUrl].map(([url, routedIds]) => ({ url, routedIds }));
}

/**
 * The server that serves an organization now. `unavailable` is a private one this process has no
 * route to: its rows are on no server a read can reach, whatever a server it left still stores.
 */
export type ClickHouseServingServer =
  | { readonly kind: "shared" }
  | { readonly kind: "private"; readonly url: string }
  | { readonly kind: "unavailable" };

/**
 * Whether a row counts on the server at `url`, or on the shared one without it. A row whose owner
 * is not known counts where it is stored.
 */
export function isServedBy({
  server,
  url,
}: {
  server: ClickHouseServingServer | undefined;
  url: string | undefined;
}): boolean {
  if (server === undefined) return true;
  return server.kind === "private"
    ? server.url === url
    : server.kind === "shared" && url === undefined;
}

/** Why a recorded private organization is refused rather than served from the shared server. */
export type PrivateRouteProblem = "missing" | "malformed";

/** A private route the organization needs but this process cannot use. */
export interface PrivateRouteRefusal {
  readonly organizationId: string;
  /** The variable to set or fix, by name; never its value. */
  readonly variable: string;
  readonly problem: PrivateRouteProblem;
}

/** One private route variable as this process parsed it, by name; never its value. */
export interface PrivateRouteVariable {
  readonly organizationId: string;
  readonly label: string;
  readonly variable: string;
  readonly state: "present" | "malformed";
}

/** Raised when a private organization's route is missing or malformed. Never fall back on this. */
export class PrivateRouteUnavailableError extends Error {
  constructor(readonly refusal: PrivateRouteRefusal) {
    super(
      `Cannot route ClickHouse statement: organisation "${refusal.organizationId}" keeps its data on ` +
        `its own server, and ${refusal.variable} is ${refusal.problem}. ` +
        "Refusing to fall back to the shared instance.",
    );
    this.name = "PrivateRouteUnavailableError";
  }
}

/** Turns a refused private route into the error a caller sees; the plain error by default. */
export abstract class PrivateRouteRefusalFactory {
  abstract create(refusal: PrivateRouteRefusal): unknown;
}

/** The variable a recorded label names: `<prefix><label>__<organizationId>`. */
export function privateRouteVariableOf({
  prefix,
  label,
  organizationId,
}: {
  prefix: string;
  label: string;
  organizationId: string;
}): string {
  return label === "" ? `${prefix}${organizationId}` : `${prefix}${label}__${organizationId}`;
}

/** Splits a family variable's name: the organization follows the last `__`, the label before. */
export function privateRouteNameOf({ prefix, variable }: { prefix: string; variable: string }): {
  label: string;
  organizationId: string;
} {
  const suffix = variable.slice(prefix.length);
  const separator = suffix.lastIndexOf("__");
  return separator >= 0
    ? { label: suffix.slice(0, separator), organizationId: suffix.slice(separator + 2) }
    : { label: "", organizationId: suffix };
}

function isUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export interface RoutingTable {
  /** organizationId -> connection url. */
  readonly routes: ReadonlyMap<string, string>;
  /** Env vars that were present but unusable, for the caller to report. */
  readonly skipped: readonly { envVar: string; reason: string }[];
  /**
   * A guessed `<label>__<organizationId>` split. Surface loudly: wrong, and
   * the intended organisation's tenants fall through to shared.
   */
  readonly ambiguous: readonly { envVar: string; organizationId: string }[];
  /** organizationId -> the variable naming its usable route. */
  readonly variables?: ReadonlyMap<string, string>;
  /** organizationId -> the variable naming its unusable route: refused, never shared. */
  readonly malformed?: ReadonlyMap<string, string>;
  /**
   * organizationId -> the label of its retired route: the organization moved back to shared, so
   * a recorded label equal to it is served from shared instead of refused.
   */
  readonly retired?: ReadonlyMap<string, string>;
  /** organizationId -> the variable naming the route this identity lacks: refused, never shared. */
  readonly missing?: ReadonlyMap<string, string>;
}

/**
 * Pure and total: never throws for a malformed entry (collected in
 * `skipped`), except a duplicate organisation — there's no safe way to pick.
 */
export function parseRoutingTable(
  env: Record<string, string | undefined>,
  { prefix = PRIVATE_ROUTE_ENV_PREFIX }: { prefix?: string } = {},
): RoutingTable {
  return parseRouteFamily({ env, prefix });
}

/** The staged family, parsed by the same rules as the routes; never handed to a router. */
export function parseStagedRoutingTable(env: Record<string, string | undefined>): RoutingTable {
  return parseRouteFamily({ env, prefix: STAGED_ROUTE_ENV_PREFIX });
}

/** The retired family, parsed by the same rules as the routes; never handed to a router. */
export function parseRetiredRoutingTable(env: Record<string, string | undefined>): RoutingTable {
  return parseRouteFamily({ env, prefix: RETIRED_ROUTE_ENV_PREFIX });
}

function parseRouteFamily({
  env,
  prefix,
}: {
  env: Record<string, string | undefined>;
  prefix: string;
}): RoutingTable {
  const routes = new Map<string, string>();
  const source = new Map<string, string>();
  const variables = new Map<string, string>();
  const malformed = new Map<string, string>();
  const skipped: { envVar: string; reason: string }[] = [];
  const ambiguous: { envVar: string; organizationId: string }[] = [];

  for (const [envVar, value] of Object.entries(env)) {
    if (!envVar.startsWith(prefix)) continue;

    const { label, organizationId } = privateRouteNameOf({ prefix, variable: envVar });

    if (organizationId === "") {
      skipped.push({ envVar, reason: "no organization id in the name" });
      continue;
    }

    // Guessing wrong here is a silent fail-open: the intended organisation
    // gets no route and its tenants fall through to shared.
    if (label.includes("__")) {
      ambiguous.push({ envVar, organizationId });
    }

    const existing = source.get(organizationId);
    if (existing !== undefined) {
      throw new DuplicateRouteError({
        organizationId,
        first: existing,
        second: envVar,
      });
    }
    source.set(organizationId, envVar);

    const url = value?.trim() ?? "";
    if (url === "" || !isUrl(url)) {
      skipped.push({ envVar, reason: url === "" ? "empty value" : "not a URL" });
      malformed.set(organizationId, envVar);
      continue;
    }

    routes.set(organizationId, url);
    variables.set(organizationId, envVar);
  }

  return { routes, skipped, ambiguous, variables, malformed };
}

/**
 * A user aggregate spans every organisation it belongs to, so membership
 * must not decide where it lands — placed on shared with no lookup.
 */
export const PLATFORM_TENANT = "__platform__" as const;

/** Resolves a tenant to its organisation. Backed by the control-plane database. */
export interface TenantDirectory {
  /** Null means "no such tenant" — an error, never a shared fallback. */
  organizationForTenant(tenantId: string): Promise<string | null>;
  /**
   * The private labels recorded for an organization the first time it was routed privately
   * (organization module). Absent: nothing is recorded, as before.
   */
  recordedPrivateDataplaneOf?(organizationId: string): Promise<RecordedPrivateDataplane>;
  /** Drops every recorded label it remembers, so the next statement reads where its organization is. */
  forgetRecorded?(): void;
}

/** An organization's recorded private ClickHouse and S3 labels; null where none was seen. */
export interface RecordedPrivateDataplane {
  readonly clickhouseLabel: string | null;
  readonly s3Label: string | null;
}

export interface TenantRouterOptions {
  table: RoutingTable;
  directory: TenantDirectory;
  /**
   * Bounds memory only — a cached answer never goes stale (org membership
   * is fixed at creation), so eviction is the only reason to drop one.
   */
  maxCacheEntries?: number | undefined;
  /** What a refused private route throws; {@link PrivateRouteUnavailableError} by default. */
  refusal?: PrivateRouteRefusalFactory | undefined;
}

/** The router's whole answer for a tenant, refusing nothing: a caller decides on disagreement. */
export interface TenantPlacement {
  readonly organizationId: string;
  /** Recorded as keeping its data on its own server, or its route variable is malformed. */
  readonly recordedPrivate: boolean;
  /** Where this process resolves it: its private route, or shared where it has none. */
  readonly route: TenantRoute;
}

/** A tenant's placement as the routed client reports it: a server's origin, never its URL. */
export interface ClickHouseTenantPlacement {
  /** `"shared"`, or the organisation whose private route it resolves to. */
  readonly target: string;
  readonly recordedPrivate: boolean;
  /** The credential-free origin of the resolved server; null where this process has none. */
  readonly origin: string | null;
}

export interface TenantRouter {
  route(tenantId: string): Promise<TenantRoute>;
  /** The recorded placement beside the resolved route, so a gate can refuse when they disagree. */
  placementOf(tenantId: string): Promise<TenantPlacement>;
  /** The same for a known organization. */
  placementOfOrganization(organizationId: string): Promise<TenantPlacement>;
  /** Where a known organization's statements go; refuses a recorded private one with no route. */
  routeOrganization(organizationId: string): Promise<TenantRoute>;
  /** Throws the refusal for an organisation whose configured route is malformed or missing. */
  assertRoutable(organizationId: string): void;
  /** The organisation a tenant belongs to, from the same cached directory `route` reads. */
  organizationOf(tenantId: string): Promise<string>;
  /**
   * Drop every cached mapping. Nothing in normal operation needs this - the
   * mapping is immutable - but it keeps a test deterministic and gives an
   * operator a way to clear state after a directory misconfiguration.
   */
  invalidateAll(): void;
  /** Entries currently cached; exposed so a caller can meter the bound. */
  size(): number;
}

const DEFAULT_MAX_CACHE_ENTRIES = 10_000;

/** Map preserves insertion order, so the first key is the oldest write and is evicted first. */
function rememberBounded({
  cache,
  maxCacheEntries,
  tenantId,
  organizationId,
}: {
  cache: Map<string, string>;
  maxCacheEntries: number;
  tenantId: string;
  organizationId: string;
}): void {
  if (cache.size >= maxCacheEntries) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(tenantId, organizationId);
}

class PlainRefusal extends PrivateRouteRefusalFactory {
  create(refusal: PrivateRouteRefusal): unknown {
    return new PrivateRouteUnavailableError(refusal);
  }
}

/** Throws for an unrouted organisation the table names as malformed or missing; never shared. */
function assertConfiguredRoutable({
  table,
  refusal,
  organizationId,
}: {
  table: TenantRouterOptions["table"];
  refusal: PrivateRouteRefusalFactory;
  organizationId: string;
}): void {
  if (table.routes.has(organizationId)) return;
  const broken = table.malformed?.get(organizationId);
  if (broken !== undefined) {
    throw refusal.create({ organizationId, variable: broken, problem: "malformed" });
  }
  const lacking = table.missing?.get(organizationId);
  if (lacking !== undefined) {
    throw refusal.create({ organizationId, variable: lacking, problem: "missing" });
  }
}

/** The route of the placement an organization is recorded on; refused where there is none. */
function routeOnPlacement({
  table,
  refusal,
  organizationId,
  placementId,
}: {
  table: TenantRouterOptions["table"];
  refusal: PrivateRouteRefusalFactory;
  organizationId: string;
  placementId: string;
}): TenantRoute {
  const url = table.routes.get(placementId);
  if (url !== undefined) return { kind: "private", organizationId: placementId, url };
  const malformed = table.malformed?.get(placementId);
  const variable = privateRouteVariableOf({
    prefix: PRIVATE_ROUTE_ENV_PREFIX,
    label: placementId.slice(PLACEMENT_ID_PREFIX.length),
    organizationId: placementId,
  });
  throw refusal.create({
    organizationId,
    variable: malformed ?? table.missing?.get(placementId) ?? variable,
    problem: malformed === undefined ? "missing" : "malformed",
  });
}

/**
 * The platform tenant and any organization never recorded as private share the cluster. A
 * malformed route, or a recorded one now missing, is refused: never the shared server.
 */
async function routeForOrganization({
  table,
  directory,
  refusal,
  organizationId,
}: {
  table: TenantRouterOptions["table"];
  directory: TenantDirectory;
  refusal: PrivateRouteRefusalFactory;
  organizationId: string;
}): Promise<TenantRoute> {
  if (organizationId === PLATFORM_TENANT) return { kind: "shared" };
  const url = table.routes.get(organizationId);
  if (url !== undefined) return { kind: "private", organizationId, url };

  assertConfiguredRoutable({ table, refusal, organizationId });
  const recorded = await directory.recordedPrivateDataplaneOf?.(organizationId);
  // A process that follows a move takes the route up at any time, also while it was looked up.
  const followed = table.routes.get(organizationId);
  if (followed !== undefined) return { kind: "private", organizationId, url: followed };
  const label = recorded?.clickhouseLabel ?? null;
  if (label !== null && isPlacementId(label)) {
    return routeOnPlacement({ table, refusal, organizationId, placementId: label });
  }
  if (recorded?.clickhouseLabel != null && !movedBack({ table, organizationId, recorded })) {
    const variable = privateRouteVariableOf({
      prefix: PRIVATE_ROUTE_ENV_PREFIX,
      label: recorded.clickhouseLabel,
      organizationId,
    });
    throw refusal.create({ organizationId, variable, problem: "missing" });
  }
  return { kind: "shared" };
}

/** The organization's retired route names the label it was recorded under: it moved back. */
function movedBack({
  table,
  organizationId,
  recorded,
}: {
  table: TenantRouterOptions["table"];
  organizationId: string;
  recorded: RecordedPrivateDataplane;
}): boolean {
  const label = table.retired?.get(organizationId);
  return label !== undefined && label === recorded.clickhouseLabel;
}

/** What was recorded beside the route resolved, for {@link TenantRouter.placementOf}. */
async function placementForOrganization({
  table,
  directory,
  organizationId,
}: {
  table: TenantRouterOptions["table"];
  directory: TenantDirectory;
  organizationId: string;
}): Promise<TenantPlacement> {
  if (organizationId === PLATFORM_TENANT) {
    return { organizationId, recordedPrivate: false, route: { kind: "shared" } };
  }
  const recorded = await directory.recordedPrivateDataplaneOf?.(organizationId);
  const label = recorded?.clickhouseLabel ?? null;
  const isOnPlacement = !table.routes.has(organizationId) && label !== null && isPlacementId(label);
  const routedId = isOnPlacement ? label : organizationId;
  const url = table.routes.get(routedId);
  return {
    organizationId,
    recordedPrivate:
      (recorded?.clickhouseLabel != null && !movedBack({ table, organizationId, recorded })) ||
      table.malformed?.has(organizationId) === true ||
      table.missing?.has(organizationId) === true,
    route:
      url === undefined ? { kind: "shared" } : { kind: "private", organizationId: routedId, url },
  };
}

export function createTenantRouter({
  table,
  directory,
  maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
  refusal = new PlainRefusal(),
}: TenantRouterOptions): TenantRouter {
  // `NaN` and `Infinity` both make `cache.size >= maxCacheEntries` false
  // forever, which removes the bound this option exists to impose and lets a
  // long-lived worker grow the map for the life of the process.
  if (!Number.isInteger(maxCacheEntries) || maxCacheEntries < 1) {
    throw new RangeError("maxCacheEntries must be a positive integer");
  }

  const cache = new Map<string, string>();

  const organizationFor = async (tenantId: string): Promise<string> => {
    const cached = cache.get(tenantId);
    if (cached !== undefined) return cached;

    const resolved = await directory.organizationForTenant(tenantId);
    if (resolved === null || resolved === "") {
      // Deliberately not cached. A tenant that does not exist yet is a
      // different thing from one that never will, and caching the negative
      // would make a newly created project unroutable until eviction.
      throw new UnknownTenantError(tenantId);
    }
    rememberBounded({ cache, maxCacheEntries, tenantId, organizationId: resolved });
    return resolved;
  };

  return {
    async route(tenantId) {
      if (tenantId === "") throw new UnknownTenantError(tenantId);

      const organizationId = await organizationFor(tenantId);
      return routeForOrganization({ table, directory, refusal, organizationId });
    },
    async placementOf(tenantId) {
      if (tenantId === "") throw new UnknownTenantError(tenantId);

      const organizationId = await organizationFor(tenantId);
      return placementForOrganization({ table, directory, organizationId });
    },
    placementOfOrganization(organizationId) {
      return placementForOrganization({ table, directory, organizationId });
    },
    routeOrganization(organizationId) {
      return routeForOrganization({ table, directory, refusal, organizationId });
    },
    assertRoutable(organizationId) {
      if (organizationId === PLATFORM_TENANT) return;
      assertConfiguredRoutable({ table, refusal, organizationId });
    },
    async organizationOf(tenantId) {
      if (tenantId === "") throw new UnknownTenantError(tenantId);

      return organizationFor(tenantId);
    },
    invalidateAll() {
      cache.clear();
    },
    size() {
      return cache.size;
    },
  };
}
