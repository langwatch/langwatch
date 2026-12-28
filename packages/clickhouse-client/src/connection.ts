import type { ClickHouseConfiguration } from "./config.ts";
import { SHARED_CLICKHOUSE_TARGET } from "./idIndexFlags.ts";
import type { OrganizationMoves, StagedServer } from "./organizationMoves.ts";
import {
  type ClickHouseServingServer,
  createTenantRouter,
  isPlacementId,
  type PrivateRouteRefusalFactory,
  type TenantDirectory,
  type TenantRoute,
  type ClickHouseTenantPlacement,
  type TenantRouter,
} from "./tenancy.ts";
import { TenantScopeError } from "./tenantGuard.ts";

export interface ClickHouseCloseableClient {
  close: () => Promise<void>;
}

export interface ClickHouseClientCreationInput {
  url: string;
  instance: string;
  cluster: string;
  maxOpenConnections: number;
}

/** The process supplies the vendor-specific client construction once. */
export abstract class ClickHouseClientFactory<Client extends ClickHouseCloseableClient> {
  abstract create(input: ClickHouseClientCreationInput): Client;
}

export class ClickHouseNotConfiguredError extends Error {
  constructor() {
    super("ClickHouse is not configured for this process.");
    this.name = "ClickHouseNotConfiguredError";
  }
}

export class ClickHouseConnectionClosedError extends Error {
  constructor() {
    super("ClickHouse connection is closing or has already closed.");
  }
}

export interface ClickHouseConnectionServiceOptions<Client extends ClickHouseCloseableClient> {
  directory: TenantDirectory;
  clientFactory: ClickHouseClientFactory<Client>;
  maxTenantCacheEntries?: number | undefined;
  /** What a refused private route throws; the router's plain error by default. */
  refusal?: PrivateRouteRefusalFactory | undefined;
  /** The organizations that can move between servers while this process runs. */
  moving?: MovingOrganizations | undefined;
}

/** The staged servers a process may start to serve, and the routes that change as it does. */
export interface MovingOrganizations {
  readonly moves: Pick<OrganizationMoves, "assertKnown">;
  /** Every private route by organisation, live ones included; the moves change it in place. */
  readonly routes: ReadonlyMap<string, string>;
  readonly staged: readonly StagedServer[];
}

export interface ClickHouseInstance<Client extends ClickHouseCloseableClient> {
  target: string;
  client: Client;
}

/** Resources returned together to the process composition root. */
export class ClickHouseConnection<Client extends ClickHouseCloseableClient> {
  private closePromise: Promise<void> | undefined;
  private readonly clientByUrl = new Map<string, Client>();
  private readonly endpointByUrl = new Map<
    string,
    { instance: string; cluster: string; target: string }
  >();
  /** Clients of a server this process already serves, resolving names in a move's database. */
  private readonly moveUrls = new Set<string>();
  /** Private routes by organisation: the configured ones, or the moving ones in place of them. */
  private readonly routes: ReadonlyMap<string, string>;
  /** Whether a variable names a placement, usable or not, that an organization can be on. */
  private readonly hasPlacements: boolean;
  private state: "open" | "closing" | "closed" = "open";

  private readonly configuration: ClickHouseConfiguration;
  private readonly router: TenantRouter;
  private readonly clientFactory: ClickHouseClientFactory<Client>;
  private readonly moving: MovingOrganizations | undefined;

  private constructor({
    configuration,
    router,
    clientFactory,
    moving,
  }: {
    configuration: ClickHouseConfiguration;
    router: TenantRouter;
    clientFactory: ClickHouseClientFactory<Client>;
    moving?: MovingOrganizations | undefined;
  }) {
    this.configuration = configuration;
    this.router = router;
    this.clientFactory = clientFactory;
    this.moving = moving;
    this.routes =
      moving?.routes ??
      new Map([...configuration.privateRoutes].map(([id, { url }]) => [id, url] as const));
    this.hasPlacements = [
      ...this.routes.keys(),
      ...(configuration.malformedPrivateRoutes?.keys() ?? []),
      ...(configuration.missingPrivateRoutes?.keys() ?? []),
    ].some(isPlacementId);
    const shared = configuration.shared;
    if (shared !== undefined) {
      this.endpointByUrl.set(shared.url, {
        instance: "shared",
        cluster: shared.cluster,
        target: "shared",
      });
    }
    const privateRoutes = [...configuration.privateRoutes.values()].toSorted((left, right) =>
      left.organizationId.localeCompare(right.organizationId),
    );
    for (const route of privateRoutes) {
      if (this.endpointByUrl.has(route.url)) continue;
      this.endpointByUrl.set(route.url, {
        instance: route.organizationId,
        cluster: route.cluster,
        target: route.organizationId,
      });
    }
    for (const { organizationId, url } of moving?.staged ?? []) {
      if (this.endpointByUrl.has(url)) continue;
      this.endpointByUrl.set(url, {
        instance: organizationId,
        cluster: organizationId,
        target: organizationId,
      });
    }
  }

  static create<Client extends ClickHouseCloseableClient>(input: {
    configuration: ClickHouseConfiguration;
    router: TenantRouter;
    clientFactory: ClickHouseClientFactory<Client>;
    moving?: MovingOrganizations | undefined;
  }): ClickHouseConnection<Client> {
    return new ClickHouseConnection(input);
  }

  async resolve(tenantId: string): Promise<Client> {
    this.assertOpen();
    const route = await this.router.route(tenantId);
    this.assertOpen();
    return route.kind === "shared" ? this.shared() : this.resolveOrganization(route.organizationId);
  }

  /** The organisation a tenant belongs to, from the router's cache. */
  organizationOf(tenantId: string): Promise<string> {
    this.assertOpen();
    return this.router.organizationOf(tenantId);
  }

  /** The router's recorded placement and resolved server for a tenant; refuses nothing itself. */
  async placementOf(tenantId: string): Promise<ClickHouseTenantPlacement> {
    this.assertOpen();
    const { recordedPrivate, route } = await this.router.placementOf(tenantId);
    const url = route.kind === "private" ? route.url : this.configuration.shared?.url;
    return {
      target: route.kind === "private" ? route.organizationId : SHARED_CLICKHOUSE_TARGET,
      recordedPrivate,
      origin: url === undefined ? null : new URL(url).origin,
    };
  }

  /**
   * Where a declared tenant set is answered: its organisation's route. A set spanning
   * organisations is refused, since no single server holds every tenant's rows, and so is a
   * recorded private organisation whose route is missing: never the shared server.
   */
  async routeTenantSet({
    tenantId,
    tenantIds,
    organizationId: routed,
  }: {
    tenantId: string;
    tenantIds: readonly string[];
    organizationId?: string | undefined;
  }): Promise<TenantRoute> {
    this.assertOpen();
    const resolved = await Promise.all(tenantIds.map((each) => this.router.organizationOf(each)));
    const organizations = [...new Set(routed === undefined ? resolved : [routed, ...resolved])];
    const [organizationId] = organizations;
    if (organizations.length !== 1 || organizationId === undefined) {
      throw new TenantScopeError(
        { kind: "tenant-set-spans-organizations", organizations },
        tenantId,
      );
    }
    const url = this.routes.get(organizationId);
    if (url !== undefined) return { kind: "private", organizationId, url };
    const route = await this.router.routeOrganization(organizationId);
    this.assertOpen();
    return route;
  }

  /** The one server a declared tenant set is answered on, by {@link routeTenantSet}'s rules. */
  async resolveTenantSet(input: {
    tenantId: string;
    tenantIds: readonly string[];
    organizationId?: string | undefined;
  }): Promise<Client> {
    const route = await this.routeTenantSet(input);
    return route.kind === "shared" ? this.shared() : this.resolveOrganization(route.organizationId);
  }

  /**
   * The server of an organisation a statement names. Its recorded placement is looked up only
   * where this process has a placement: anywhere else it is resolved without I/O.
   */
  async resolveNamedOrganization(organizationId: string): Promise<Client> {
    if (!this.hasPlacements || this.routes.has(organizationId)) {
      return this.resolveOrganization(organizationId);
    }
    const route = await this.router.routeOrganization(organizationId);
    this.assertOpen();
    return this.resolveOrganization(
      route.kind === "shared" ? organizationId : route.organizationId,
    );
  }

  /**
   * The target an organisation's statements are counted and bound under. It refuses nothing: the
   * identity that sends a statement refuses a route it lacks.
   */
  async targetOfOrganization(organizationId: string): Promise<string> {
    if (this.routes.has(organizationId)) return organizationId;
    if (!this.hasPlacements) return SHARED_CLICKHOUSE_TARGET;
    const { route } = await this.router.placementOfOrganization(organizationId);
    return route.kind === "shared" ? SHARED_CLICKHOUSE_TARGET : route.organizationId;
  }

  /** The server that serves an organisation now, unavailable where this process cannot reach it. */
  async servingServerOf(organizationId: string): Promise<ClickHouseServingServer> {
    const own = this.routes.get(organizationId);
    if (own !== undefined) return { kind: "private", url: own };
    if (!this.hasPlacements) return { kind: "shared" };
    const { recordedPrivate, route } = await this.router.placementOfOrganization(organizationId);
    if (route.kind === "private") return { kind: "private", url: route.url };
    return { kind: recordedPrivate ? "unavailable" : "shared" };
  }

  /**
   * Resolves a known organisation without a directory lookup. One whose route this identity lacks
   * or cannot parse is refused by the variable to set, never answered on the shared server.
   */
  resolveOrganization(organizationId: string): Client {
    this.assertOpen();
    this.moving?.moves.assertKnown({ organizationId });
    const url = this.routes.get(organizationId);
    if (url === undefined) {
      this.router.assertRoutable(organizationId);
      return this.shared();
    }
    return this.clientFor(url);
  }

  /** The server of `client`, for statements whose names resolve in another of its databases. */
  inDatabase({ client, database }: { client: Client; database: string }): Client {
    this.assertOpen();
    const [url] = [...this.clientByUrl].find(([, created]) => created === client) ?? [];
    const endpoint = url === undefined ? undefined : this.endpointByUrl.get(url);
    if (url === undefined || endpoint === undefined) {
      throw new Error("A move's database is reached through a client this connection created.");
    }
    const named = new URL(url);
    named.pathname = `/${database}`;
    named.searchParams.delete("database");
    const moveUrl = named.toString();
    if (!this.endpointByUrl.has(moveUrl)) {
      this.endpointByUrl.set(moveUrl, endpoint);
      this.moveUrls.add(moveUrl);
    }
    return this.clientFor(moveUrl);
  }

  /** Returns the shared endpoint when this process is configured to have one. */
  shared(): Client {
    this.assertOpen();
    const shared = this.configuration.shared;
    if (shared === undefined) throw new ClickHouseNotConfiguredError();
    return this.clientFor(shared.url);
  }

  /** The organisation naming a private endpoint's client, as its migrations do; none for shared. */
  privateTargetOf(client: Client): string | undefined {
    for (const [url, created] of this.clientByUrl) {
      if (created !== client) continue;
      const target = this.endpointByUrl.get(url)?.target;
      return target === "shared" ? undefined : target;
    }
    return undefined;
  }

  /** Builds each physical endpoint once for migrations, schema checks and shutdown. */
  instances(): readonly ClickHouseInstance<Client>[] {
    this.assertOpen();
    const instances: ClickHouseInstance<Client>[] = [];
    for (const [url, endpoint] of this.endpointByUrl) {
      if (!this.serves({ url, target: endpoint.target })) continue;
      instances.push({ target: endpoint.target, client: this.clientFor(url) });
    }
    return instances;
  }

  /** Whether an endpoint serves statements now: not a staged one, nor a move's own database. */
  private serves({ url, target }: { url: string; target: string }): boolean {
    if (this.moveUrls.has(url)) return false;
    return target === "shared" || this.routes.get(target) === url;
  }

  /** Lists only endpoints already materialised by a caller; never creates one. */
  createdInstances(): readonly ClickHouseInstance<Client>[] {
    this.assertOpen();
    return [...this.clientByUrl].map(([url, client]) => {
      const endpoint = this.endpointByUrl.get(url);
      if (endpoint === undefined)
        throw new Error(`No configured ClickHouse endpoint for URL "${url}".`);
      return { target: endpoint.target, client };
    });
  }

  /** Clears cached tenant-directory answers without changing endpoint clients. */
  invalidateTenantCache(): void {
    this.assertOpen();
    this.router.invalidateAll();
  }

  /**
   * Drops materialised private endpoint clients while keeping the process's
   * connection graph usable — the compatibility lifecycle for callers that
   * historically cleared only that cache. Not shutdown; never closes a shared endpoint.
   */
  async clearPrivateClients(): Promise<void> {
    this.assertOpen();
    const privateUrls = [...this.clientByUrl.keys()].filter((url) => {
      const endpoint = this.endpointByUrl.get(url);
      return endpoint?.target !== "shared";
    });
    const clients = privateUrls.map((url) => this.clientByUrl.get(url));
    const results = await Promise.allSettled(
      clients
        .filter((client): client is Client => client !== undefined)
        .map((client) => client.close()),
    );
    for (const url of privateUrls) this.clientByUrl.delete(url);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure !== undefined) throw failure.reason;
  }

  /** Number of physical private endpoint clients currently materialised. */
  privateClientCount(): number {
    this.assertOpen();
    return [...this.clientByUrl.keys()].filter(
      (url) => this.endpointByUrl.get(url)?.target !== "shared",
    ).length;
  }

  /** Closes every created endpoint, retaining the first failure after all cleanup runs. */
  closeOnce(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.state = "closing";
    this.closePromise = this.closeAll();
    return this.closePromise;
  }

  private clientFor(url: string): Client {
    const cached = this.clientByUrl.get(url);
    if (cached !== undefined) return cached;

    const endpoint = this.endpointByUrl.get(url);
    if (endpoint === undefined)
      throw new Error(`No configured ClickHouse endpoint for URL "${url}".`);

    const client = this.clientFactory.create({
      url,
      instance: endpoint.instance,
      cluster: endpoint.cluster,
      maxOpenConnections: this.configuration.poolSizing.size,
    });
    this.clientByUrl.set(url, client);
    return client;
  }

  private async closeAll(): Promise<void> {
    try {
      const results = await Promise.allSettled(
        [...this.clientByUrl.values()].map((client) => client.close()),
      );
      const failure = results.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (failure !== undefined) throw failure.reason;
    } finally {
      this.state = "closed";
    }
  }

  private assertOpen(): void {
    if (this.state !== "open") throw new ClickHouseConnectionClosedError();
  }
}

/** Explicit, side-effect-free-until-called construction of one process connection graph. */
export class ClickHouseConnectionService<Client extends ClickHouseCloseableClient> {
  private readonly directory: TenantDirectory;
  private readonly clientFactory: ClickHouseClientFactory<Client>;
  private readonly maxTenantCacheEntries: number | undefined;
  private readonly refusal: PrivateRouteRefusalFactory | undefined;
  private readonly moving: MovingOrganizations | undefined;

  private constructor(options: ClickHouseConnectionServiceOptions<Client>) {
    this.moving = options.moving;
    this.directory = options.directory;
    this.clientFactory = options.clientFactory;
    this.maxTenantCacheEntries = options.maxTenantCacheEntries;
    this.refusal = options.refusal;
  }

  static create<Client extends ClickHouseCloseableClient>(
    options: ClickHouseConnectionServiceOptions<Client>,
  ): ClickHouseConnectionService<Client> {
    return new ClickHouseConnectionService(options);
  }

  connect(configuration: ClickHouseConfiguration): ClickHouseConnection<Client> {
    const routes =
      this.moving?.routes ??
      new Map(
        [...configuration.privateRoutes.values()].map(
          ({ organizationId, url }) => [organizationId, url] as const,
        ),
      );
    const router = createTenantRouter({
      table: {
        routes,
        skipped: [],
        ambiguous: [],
        ...(configuration.malformedPrivateRoutes === undefined
          ? {}
          : { malformed: configuration.malformedPrivateRoutes }),
        ...(configuration.retiredPrivateRoutes === undefined
          ? {}
          : { retired: configuration.retiredPrivateRoutes }),
        ...(configuration.missingPrivateRoutes === undefined
          ? {}
          : { missing: configuration.missingPrivateRoutes }),
      },
      directory: this.directory,
      ...(this.refusal === undefined ? {} : { refusal: this.refusal }),
      ...(this.maxTenantCacheEntries === undefined
        ? {}
        : { maxCacheEntries: this.maxTenantCacheEntries }),
    });
    return ClickHouseConnection.create({
      configuration,
      router,
      clientFactory: this.clientFactory,
      moving: this.moving,
    });
  }
}

/** Idempotent shutdown for the endpoints constructed by one process graph. */
export class ClickHouseShutdownService {
  private constructor() {}

  static create(): ClickHouseShutdownService {
    return new ClickHouseShutdownService();
  }

  shutdown<Client extends ClickHouseCloseableClient>(
    connection: ClickHouseConnection<Client>,
  ): Promise<void> {
    return connection.closeOnce();
  }
}
