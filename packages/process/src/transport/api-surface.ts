import { timingSafeEqual } from "node:crypto";

import {
  BatchingNotSupportedError,
  type RateLimiter,
  type RawHttpHost,
  SurfaceBlankSecretError,
  SurfaceUnconfiguredError,
  SurfaceUnverifiedError,
  type TransportPeers,
  type WebSocketHost,
} from "@langwatch/api";
import {
  type ApiDoor,
  BrowserBundle,
  EmbeddedDocument,
  FramedDocument,
  type HttpFailureAnswer,
  HttpMux,
  mountApiDiscovery,
  type NodeHandler,
  openApiDoor,
  type RestCaller,
  type RestIdentity,
  SessionReader,
  type TransportSelection,
} from "@langwatch/api/hosting";
import {
  ClientAddress,
  InternalNetworkGate,
  RequestTargetScope,
  SecurityHeaders,
  servesPlainHttp,
} from "@langwatch/api/policy";
import {
  BrowserSessionIdentity,
  canonicalErrorAnswer,
  IdempotencyLedger,
  type IdempotentRunner,
  loggerMiddleware,
  openConfirmationGate,
  openStaffAccessGate,
  recordAnsweredCause,
  recordRequestPrincipal,
  RestHost,
  type RestConfirmationGate,
  type RestStaffAccessGate,
} from "@langwatch/api/rest";
import {
  bindTrpcMiddlewareContext,
  defineMiddlewareContext,
  SseLane,
  TrpcHost,
  type TrpcRequestContext,
} from "@langwatch/api/trpc";
import { createLogger, type Logger } from "@langwatch/observability";
import { noteRouteTemplate } from "@langwatch/observability/metrics";
import type { ProcessMemberSource } from "@langwatch/process-stores";
import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { type Context, Hono } from "hono";
import { matchedRoutes } from "hono/route";
import { z } from "zod";

import type { ExposedSurface } from "../process-supply.ts";
import type { ApiUiBundle } from "./bundle-config.ts";
import { docsCrossOrigin } from "./docs-cross-origin.ts";
import { idempotencyReceiptsOn } from "./idempotency-receipts.ts";

export type ApiSurfaceComposition = Readonly<{
  members: ProcessMemberSource;
  logger: Logger;
  stores: Readonly<{ database: boolean; redis: boolean }>;
  bundle: ApiUiBundle | undefined;
  instanceAdmin: RestIdentity;
  trustedProxies: readonly string[] | undefined;
  /** TRUST_CLOUDFLARE_CLIENT_IP: honour CF-Connecting-IP from a peer inside `trustedProxies`. */
  trustCloudflare: boolean;
  /** Whether `/api/internal/*` refuses proxied or public peers (ADR-224). */
  internalRoutesPrivateNetworkOnly: boolean;
  /** INTERNAL_ROUTES_NETWORKS: when set, the only ranges besides loopback that reach them. */
  internalRoutesNetworks: readonly string[];
  internalRoutesExtraNetworks: readonly string[];
  /** LangWatch Cloud's connect host, served only its connect routes; undefined scopes no host. */
  connectHost: string | undefined;
  executionProxyBaseUrl: string | undefined;
  /** The deployment's public address, which a proxy in front of the API may hide from it. */
  publicBaseUrl: string | undefined;
  /** The documentation sites whose playground may call REST cross-origin (ADR-185). */
  docsOrigins: readonly string[];
  production: boolean;
  selection: TransportSelection;
  /** The process's one upgrade router, where every declared socket protocol mounts. */
  sockets: WebSocketHost;
  /** The raw HTTP doors, answered ahead of every route as main answered MCP. */
  doors: RawHttpHost;
}>;

export function apiSurface(
  composition: ApiSurfaceComposition,
): (peers: TransportPeers) => ExposedSurface<unknown, unknown> {
  return (peers) => {
    const surface = ApiSurface.create(composition, peers);

    return { hosts: surface.hosts, serve: () => surface.serve() };
  };
}

class ApiSurface {
  static create(composition: ApiSurfaceComposition, peers: TransportPeers): ApiSurface {
    const { members, stores } = composition;
    // auth binds the one door; a process without it refuses here, by name (record §8).
    const door = openApiDoor(peers);
    // One scope for every door that reads a raw target: the HTTP listener and socket upgrades.
    const targetScope = RequestTargetScope.create({
      connectHost: composition.connectHost,
      logger: createLogger("langwatch:request-target-scope"),
    });
    composition.sockets.withDoor(door).withTargetScope(targetScope);
    const sessions = SessionReader.create({ verify: door.sessions });
    const idempotency = stores.database
      ? IdempotencyLedger.create({
          receipts: idempotencyReceiptsOn(members.read("prisma")),
          cipher: members.read("encryption"),
        }).run
      : void 0;
    const rateLimiter = stores.redis ? members.read("rateLimiter") : void 0;

    // The module that shows confirmation cards binds the gate; none bound refuses Langy deletes.
    const confirmations = openConfirmationGate(peers);
    // The staff-access module binds the gate; none bound refuses every staff key.
    const staffAccess = openStaffAccessGate(peers);

    return new ApiSurface({
      composition,
      door,
      targetScope,
      sessions,
      idempotency,
      rateLimiter,
      confirmations,
      staffAccess,
    });
  }

  readonly #rest: RestHost | undefined;
  readonly #trpc: TrpcHost | undefined;

  private readonly composition: ApiSurfaceComposition;
  private readonly door: ApiDoor;
  private readonly targetScope: RequestTargetScope;
  private readonly sessions: SessionReader;

  private constructor({
    composition,
    door,
    targetScope,
    sessions,
    idempotency,
    rateLimiter,
    confirmations,
    staffAccess,
  }: {
    composition: ApiSurfaceComposition;
    door: ApiDoor;
    targetScope: RequestTargetScope;
    sessions: SessionReader;
    idempotency: IdempotentRunner | undefined;
    rateLimiter: RateLimiter | undefined;
    confirmations: RestConfirmationGate | undefined;
    staffAccess: RestStaffAccessGate | undefined;
  }) {
    this.composition = composition;
    this.door = door;
    this.targetScope = targetScope;
    this.sessions = sessions;
    if (composition.selection.selected.rest) {
      this.#rest = this.#restHost({ idempotency, rateLimiter, confirmations, staffAccess });
    }
    if (composition.selection.selected.trpc) this.#trpc = this.#trpcHost(rateLimiter);
  }

  #restHost({
    idempotency,
    rateLimiter,
    confirmations,
    staffAccess,
  }: {
    idempotency: IdempotentRunner | undefined;
    rateLimiter: RateLimiter | undefined;
    confirmations: RestConfirmationGate | undefined;
    staffAccess: RestStaffAccessGate | undefined;
  }): RestHost {
    return RestHost.create({
      identities: {
        ...this.door.identities,
        browser: this.#browserDoor(),
        instance_admin: this.composition.instanceAdmin,
      },
      audit: this.door.audit.rest,
      idempotency,
      rateLimiter,
      entitlements: this.door.entitlements,
      authz: this.door.authz,
      confirmations,
      staffAccess,
    });
  }

  #trpcHost(rateLimiter: RateLimiter | undefined): TrpcHost {
    return TrpcHost.create({
      sessions: this.sessions,
      authz: this.door.authz,
      logger: this.composition.logger,
      errorCausePayload: { payloadFor: browserCausePayload },
      audit: this.door.audit.trpc,
      throttle: rateLimiter ? { limiter: rateLimiter, policies: {} } : void 0,
      middlewareContext: this.#trpcMiddlewareContext(),
      sessionVersions: this.door.authz,
      entitlements: this.door.entitlements,
    });
  }

  get hosts(): {
    rest: RestHost | undefined;
    trpc: TrpcHost | undefined;
    websocket: WebSocketHost;
    rawhttp: RawHttpHost;
  } {
    const { sockets, doors } = this.composition;
    return { rest: this.#rest, trpc: this.#trpc, websocket: sockets, rawhttp: doors };
  }

  serve(): NodeHandler {
    const { composition } = this;
    const { bundle } = composition;
    const selected = composition.selection.selected;
    const page = BrowserBundle.create({
      dist: selected.bundle ? bundle?.directory : void 0,
      publicConfig: () => bundle?.head ?? "",
      ...(bundle ? { assetBase: bundle.assetBase } : {}),
      sessionReader: this.sessions,
      security: selected.bundle ? selected.bundle.security : SecurityHeaders.strict(),
      ...(selected.bundle && selected.bundle.authorizeDocument
        ? { authorizeDocument: selected.bundle.authorizeDocument }
        : {}),
    });
    this.#rest?.assertEveryRouteDeclared();
    const api = composeApiApplication(
      {
        rest: this.#rest,
        trpc: this.#trpc,
        docsOrigins: composition.docsOrigins,
        plainHttp: servesPlainHttp(composition.publicBaseUrl),
      },
      selected,
    );
    const clientAddress = ClientAddress.fromTrustedProxies({
      addresses: composition.trustedProxies,
      trustCloudflare: composition.trustCloudflare,
    });
    const mux = HttpMux.create({ reporter: composition.logger })
      .use(clientAddress)
      .use(
        InternalNetworkGate.create({
          enabled: composition.internalRoutesPrivateNetworkOnly,
          networks: composition.internalRoutesNetworks,
          extraNetworks: composition.internalRoutesExtraNetworks,
          logger: createLogger("langwatch:internal-network"),
        }),
      )
      .use(
        SecurityHeaders.strict({
          production: composition.production,
          publicBaseUrl: composition.publicBaseUrl,
        }),
      )
      .route("/api", api, { onFailure: answerApiFailure });
    for (const path of apiRootPaths(api))
      mux.route(path, api, { onFailure: answerApiFailure, exact: true });
    for (const document of selected.documents)
      mux.route(document.path, FramedDocument.create(document));
    for (const selection of selected.embedded)
      mux.route(
        selection.path,
        EmbeddedDocument.create({ selection, embedders: composition.docsOrigins }),
      );
    const listener = composition.doors.ahead(mux.route("/", page).handler);
    const { targetScope } = this;
    // A raw door (hosted MCP) answers ahead of the mux, so it reads the same resolved address.
    // The target scope reads the raw target, before any parser folds its dot segments (ADR-225).
    return (request, response) => {
      if (targetScope.refuses({ request, response })) return;
      clientAddress.handleIncoming(request);
      return listener(request, response);
    };
  }

  #browserDoor(): RestIdentity {
    return BrowserSessionIdentity.create({
      sessions: this.sessions,
      authz: this.door.authz,
      publicBaseUrl: this.composition.publicBaseUrl,
    });
  }

  #trpcMiddlewareContext() {
    return [
      bindTrpcMiddlewareContext(
        callerEmailContext,
        (ctx: TrpcRequestContext) => ctx.session?.user.email ?? null,
      ),
      bindTrpcMiddlewareContext(organizationSessionPersonContext, (ctx: TrpcRequestContext) =>
        ctx.session?.user
          ? {
              name: ctx.session.user.name ?? null,
              email: ctx.session.user.email ?? null,
              image: ctx.session.user.image ?? null,
            }
          : null,
      ),
      bindTrpcMiddlewareContext(opsOperatorContext, (ctx: TrpcRequestContext) =>
        ctx.session?.user
          ? {
              id: ctx.session.user.id,
              name: ctx.session.user.name ?? null,
              email: ctx.session.user.email ?? null,
              impersonator: ctx.session.user.impersonator
                ? {
                    id: ctx.session.user.impersonator.id,
                    email: ctx.session.user.impersonator.email ?? null,
                  }
                : null,
            }
          : null,
      ),
      bindTrpcMiddlewareContext(
        gatewaySessionContext,
        (ctx: TrpcRequestContext) => ctx.session ?? null,
      ),
      bindTrpcMiddlewareContext(
        currencyRequestHeadersContext,
        (ctx: TrpcRequestContext) => ctx.req?.headers ?? null,
      ),
      bindTrpcMiddlewareContext(shareViewerContext, (ctx: TrpcRequestContext) => {
        const userAgent = ctx.req?.headers["user-agent"];
        return {
          userId: ctx.tryActor()?.id ?? null,
          userAgent: typeof userAgent === "string" ? userAgent : null,
        };
      }),
    ];
  }
}

/** Constant-time, so how long a refusal takes says nothing about how much of it matched. */
function sameSecret({ presented, configured }: { presented: string; configured: string }): boolean {
  const presentedBytes = Buffer.from(presented);
  const configuredBytes = Buffer.from(configured);

  return (
    presentedBytes.length === configuredBytes.length &&
    timingSafeEqual(presentedBytes, configuredBytes)
  );
}

export function bearerDoor(options: { name: string; token: string | undefined }): RestIdentity {
  const { name, token } = options;
  const admit = (request: Request): RestCaller => {
    if (token === void 0) throw new SurfaceUnconfiguredError(name);
    const configured = token.trim();
    if (configured === "") throw new SurfaceBlankSecretError(name);
    const header = request.headers.get("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : header;
    if (!sameSecret({ presented, configured })) throw new SurfaceUnverifiedError(name);
    return { actor: null, scope: null, internal: { type: "internalSecret", secretName: name } };
  };

  return {
    authenticate: () => {
      throw new Error(`The "${name}" door asks no permission of the bearer it was opened on.`);
    },
    identify: ({ request }) => admit(request),
    identifyOptional: ({ request }) => admit(request),
  };
}

/** Main's instance-admin family: absent (404, before any credential) with no key set or on SaaS. */
export function instanceAdminDoor(options: {
  token: string | undefined;
  isSaas: boolean;
}): RestIdentity {
  return bearerDoor({ name: "instance-admin", token: options.isSaas ? void 0 : options.token });
}

/** A cause with no body of its own (`toResponseBody`, read by TrpcHost) that names a limit. */
function browserCausePayload(cause: unknown): Record<string, unknown> | null {
  const limit = cause as { limitType?: string; current?: number; max?: number } | undefined;

  return limit?.limitType
    ? { limitType: limit.limitType, current: limit.current, max: limit.max }
    : null;
}

const callerEmailContext = defineMiddlewareContext("callerEmail", z.string().nullable());
const organizationSessionPersonContext = defineMiddlewareContext(
  "organizationSessionPerson",
  z.unknown(),
);
const opsOperatorContext = defineMiddlewareContext("opsOperator", z.unknown());
const currencyRequestHeadersContext = defineMiddlewareContext(
  "currencyRequestHeaders",
  z.unknown(),
);
const gatewaySessionContext = defineMiddlewareContext("gatewaySession", z.unknown());
const shareViewerContext = defineMiddlewareContext(
  "shareViewer",
  z.object({ userId: z.string().nullable(), userAgent: z.string().nullable() }),
);

/**
 * The most specific non-wildcard route that matched is the request's template;
 * the mux labels its HTTP metric with it rather than the raw path.
 */
export function noteMatchedRouteTemplate(context: Context): void {
  const template = matchedRoutes(context)
    .map((route) => route.path)
    .reverse()
    .find((path) => path !== "*" && path !== "/*");
  if (template) noteRouteTemplate(context.req.raw, template);
}

/**
 * The API's whole surface: the tRPC lanes, every REST family, then the 404 — mount order is
 * match order, and only here is every declaration known to have mounted (ARCHITECTURE.md §4).
 */
export function composeApiApplication(
  hosts: {
    rest?: RestHost | undefined;
    trpc?: TrpcHost | undefined;
    docsOrigins?: readonly string[] | undefined;
    /** The deployment is served without TLS, so live streams arrive without `Sec-Fetch-Site`. */
    plainHttp?: boolean | undefined;
  },
  policies: { trpc?: SecurityHeaders; rest?: SecurityHeaders } = {},
): Hono {
  const root = new Hono();
  root.use("*", docsCrossOrigin({ origins: hosts.docsOrigins ?? [] }));

  root.use("*", async (context, next) => {
    await next();

    noteMatchedRouteTemplate(context);

    const policy =
      context.req.path === TrpcHost.path || context.req.path.startsWith(`${TrpcHost.path}/`)
        ? policies.trpc
        : policies.rest;

    for (const [name, value] of Object.entries(policy?.headers ?? {})) context.header(name, value);
  });

  if (hosts.trpc) root.route("/", trpcLanes(hosts.trpc, { plainHttp: hosts.plainHttp === true }));

  if (hosts.rest) {
    mountApiDiscovery({ root, restApp: hosts.rest.app });
    root.route("/", hosts.rest.app);
  }

  // An address under this prefix that nothing serves is the API's own 404,
  // never a page the browser application would try to route.
  root.all("*", (context) => context.json({ error: "Not Found" }, 404));

  return root;
}

/**
 * The literal paths the application serves outside `/api`, one per resource: a process routes
 * each here exactly, or the browser application answers them with its shell and a 200.
 */
function apiRootPaths(application: Hono): string[] {
  const paths = application.routes
    .map(({ path }) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path))
    .filter((path) => path.startsWith("/") && path !== "/" && !/[*:]/.test(path))
    .filter((path) => path !== "/api" && !path.startsWith("/api/"));

  return [...new Set(paths)];
}

/**
 * How the API answers a failure that escaped its middleware or preceded it:
 * the SAME serializer the families answer through, so a client cannot tell
 * which layer failed — and never receives HTML for a pre-routing crash.
 */
const answerApiFailure: HttpFailureAnswer = (failure) => canonicalErrorAnswer(failure);

/**
 * Both tRPC lanes over ONE composed router: the request lane at `/api/trpc`,
 * and the subscription lane at `/api/sse`, so a procedure is reachable live
 * exactly when it is reachable at all.
 */
function trpcLanes(trpc: TrpcHost, { plainHttp }: { plainHttp: boolean }): Hono {
  const app = new Hono();
  app.onError((failure) => answerApiFailure(failure));
  // The same access record every REST family writes, so a dashboard 5xx is seen and alerted
  // on; the procedure's own failure line stays tRPC's (policy.ts). Spec:
  // specs/observability/request-log-cause-and-level.feature
  app.use(`${TrpcHost.path}/*`, loggerMiddleware({ name: "trpc" }));
  app.use("/api/sse/*", loggerMiddleware({ name: "sse" }));

  app.all(`${TrpcHost.path}/*`, async (context) => {
    const request = context.req.raw;
    let resolved: Promise<TrpcRequestContext> | undefined;
    const createContext = () => {
      const address = ClientAddress.resolvedFor(request);
      resolved ??= trpc.context({ request, ...(address ? { address } : {}) });
      return resolved;
    };

    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.slice(TrpcHost.path.length + 1);
    if (searchParams.has("batch") || /,|%2c/i.test(path)) {
      throw new BatchingNotSupportedError();
    }

    // The session version and, on a query, the schema hash ride every answer.
    const versionHeaders = {
      ...(await trpc.sessionVersionHeaders({ context: createContext })),
      ...trpc.schemaHashHeaders({ path }),
    };
    let failure: unknown;
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: bodylessAsNoInput(request),
      router: trpc.router,
      createContext,
      allowBatching: false,
      // A query whose input is too long for a URL is sent as a POST; a mutation never runs on GET.
      allowMethodOverride: true,
      responseMeta: ({ errors }) => ({ headers: trpc.retryAfterHeaders({ errors }) }),
      onError: ({ error }) => {
        failure = error;
      },
    });
    for (const [name, value] of Object.entries(versionHeaders)) response.headers.set(name, value);
    recordTrpcFailure({ context, failure, status: response.status });
    const caller = resolved ? await resolved.catch(() => void 0) : void 0;
    recordRequestPrincipal({ context, read: () => trpcPrincipalOf(caller) });

    return response;
  });

  // The context each subscription's caller was built over, so its access record names the user.
  const sseContexts = new WeakMap<Request, TrpcRequestContext>();
  const sse = SseLane.create({
    plainHttp,
    members: {
      procedureTypeAt: (path) => trpc.procedureTypeAt(path),
      createCaller: async ({ request, signal }) => {
        const resolvedContext = await trpc.context({ request, signal });
        sseContexts.set(request, resolvedContext);
        return trpc.router.createCaller(
          // On the context AND in the caller's options: a subscription
          // procedure reads whichever its own transport gives it, and only
          // the context reaches one resolved through a v10-shaped caller.
          { ...resolvedContext, signal },
          signal ? { signal } : {},
        );
      },
    },
  });

  app.get("/api/sse/*", async (context) => {
    const request = context.req.raw;
    try {
      return await sse.answer(request, context.res.headers);
    } finally {
      recordRequestPrincipal({ context, read: () => trpcPrincipalOf(sseContexts.get(request)) });
    }
  });

  return app;
}

/** The user a tRPC request's session resolved, for its access record. */
function trpcPrincipalOf(context: TrpcRequestContext | undefined): { userId?: string } {
  const userId = context?.tryActor()?.id;
  return userId ? { userId } : {};
}

/** Records a failed answer's handled cause, not tRPC's wrapper, with its code and fault. */
function recordTrpcFailure({
  context,
  failure,
  status,
}: Readonly<{ context: Context; failure: unknown; status: number }>): void {
  if (failure === undefined || status < 400) return;
  const cause = failure instanceof TRPCError && failure.cause ? failure.cause : failure;
  recordAnsweredCause(context, { error: cause, status });
}

/** httpLink posts a no-input mutation with no body; tRPC would parse it as JSON and refuse. */
function bodylessAsNoInput(request: Request): Request {
  const bodyless = request.body === null || request.headers.get("content-length") === "0";
  if (request.method !== "POST" || !bodyless) return request;
  const { url, method, headers, signal } = request;
  const copy = new Request(url, { method, headers, signal });
  return Object.defineProperty(copy, "json", { value: async () => undefined });
}
