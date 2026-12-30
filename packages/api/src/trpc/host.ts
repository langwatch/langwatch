/**
 * Where every tRPC namespace mounts: `/api/trpc`, plus the subscription lane at `/api/sse` over the
 * SAME router. tRPC is session-authenticated by definition, so the session reader is required.
 */
import {
  DeveloperSeatRestrictedError,
  LiteMemberRestrictedError,
  MembershipDisabledError,
  type AuthzScopeLineageResult,
  type PermissionDecision,
} from "@langwatch/authorization";
import {
  SCHEMA_HASH_HEADER,
  schemaHashOf,
  type TrpcContract,
  type TrpcContractKind,
  type TrpcContractMember,
} from "@langwatch/module";
import { createLogger, type Logger } from "@langwatch/observability";
import type { AnyTRPCRouter } from "@trpc/server";
import { TRPCError } from "@trpc/server";

import type { Authorize, Entitlements, PlatformDecision } from "../access/access.ts";
import { retryAfterOf } from "../errors.ts";
import type { TrpcAuditSink, TrpcSessionVersions } from "../hosting/api-door.ts";
import type { SessionCaller, SessionReader } from "../hosting/session-reader.ts";
import type {
  FeatureTrpcHost,
  FeatureTrpcMountOptions,
  MountableTransport,
} from "../hosting/transport-hosts.ts";
import type { RateLimiter } from "../ports.ts";
import { auditScopeIds, isAuditLogExempt, redactAuditArgs, trpcFailureTraceIds } from "./audit.ts";
import {
  createTrpcRuntimePolicy,
  type TrpcAuditEntry,
  type TrpcAuthorizationDenial,
  type TrpcRequestLike,
} from "./policy.ts";
import {
  bindTrpcMiddlewareContext,
  browserSessionContext,
  browserSessionWindowContext,
  callerAddressContext,
  createTrpcErrorFormatter,
  createTrpcRuntime,
  TrpcRootDefinition,
  type TrpcErrorCausePayload,
  type TrpcMiddlewareContextBinding,
  type TrpcRoot,
  type TrpcRuntime,
  type TrpcRouterDeclaration,
  type TrpcRuntimeMembers,
} from "./runtime.ts";
import type { TrpcThrottle, TrpcThrottlePolicy } from "./throttle.ts";

/** The session version every tRPC answer carries (dev/docs/adr/170-browser-query-cache-tiers.md).
 */
const SESSION_VERSION_HEADER = "x-lw-session-version";

/** The signed-in person, as the procedures that render one read it. */
export type TrpcSessionUser = Readonly<{
  id: string;
  name?: string | null;
  email?: string | null;
  image?: string | null;
  role?: string | null;
  /** The real administrator when one is acting as this person. */
  impersonator?: TrpcSessionUser;
}>;

export type TrpcSession = Readonly<{
  user: TrpcSessionUser;
  /** The browser session's own id, where the deployment tracks one. */
  sessionId?: string;
  /** When that session began and when it ends, as ISO instants, where auth reports them. */
  startedAt?: string;
  expiresAt?: string;
}>;

/** The one context every procedure on this root is resolved against. */
export type TrpcRequestContext = {
  readonly req?: TrpcRequestLike | undefined;
  readonly res?: { statusCode?: number } | undefined;
  /**
   * Written by the declared authorization check, read by the fail-closed
   * backstop — starts false on EVERY request, so a carried-over flag cannot
   * pass a procedure because a different one was checked.
   */
  permissionChecked: boolean;
  organizationRole?: string | null;
  readonly session: TrpcSession | null;
  /** Replaced by the real one on the subscription lane; absent elsewhere. */
  readonly signal?: AbortSignal | undefined;
  /** Refuses an anonymous caller. The ONE definition of that refusal. */
  actor(): Readonly<{ id: string }>;
  /** The same answer, or nothing: the logger has to describe an anonymous caller. */
  tryActor(): Readonly<{ id: string }> | undefined;
  clientIp(): string | undefined;
};

/** Whatever this root made of one declared namespace. */
export type TrpcNamespace = unknown;

/** This transport's own refusal copy: the answers the declared check gives. */
const DENIALS: TrpcAuthorizationDenial = {
  membershipDisabled: () => new MembershipDisabledError(),
  liteMemberRestricted: (resource: string, permission?: string) =>
    new LiteMemberRestrictedError(resource, permission),
  developerSeatRestricted: (resource: string) => new DeveloperSeatRestrictedError(resource),
};

export class TrpcHost implements FeatureTrpcHost<TrpcNamespace> {
  /** The library's own place for tRPC. Not configuration, and not moveable. */
  static readonly path = "/api/trpc";

  /** The library's own place for the subscription lane over the same router. */
  static readonly streamPath = "/api/sse";

  static create(options: {
    /** Structural: this transport IS session-authenticated. */
    sessions: SessionReader;
    /** The SAME decisions REST authorizes through, never a second. */
    authz: Authorize;
    /** Where every recorded mutation lands. Absent, each one says so once. */
    audit?: TrpcAuditSink | undefined;
    /** The module-shaped cause payloads a browser interceptor reads. */
    errorCausePayload?: TrpcErrorCausePayload | undefined;
    /**
     * The counter throttled procedures count against, and the window each one
     * names by its wire path. A procedure the map does not name passes through.
     */
    throttle?:
      | Readonly<{ limiter: RateLimiter; policies: Readonly<Record<string, TrpcThrottlePolicy>> }>
      | undefined;
    /** Middleware context the process answers on every namespace at once. */
    middlewareContext?: readonly TrpcMiddlewareContextBinding<TrpcRequestContext>[] | undefined;
    /** The caller's session version (ADR-170). Absent, answers carry no version and no tag. */
    sessionVersions?: TrpcSessionVersions | undefined;
    /** The plans a procedure declaring an entitlement asks; absent, it is refused at mount. */
    entitlements?: Entitlements | undefined;
    logger?: Pick<Logger, "warn" | "error"> | undefined;
  }): TrpcHost {
    return new TrpcHost(options);
  }

  readonly #logger: Pick<Logger, "warn" | "error">;
  readonly #root: TrpcRoot<TrpcRequestContext>;
  readonly #runtime: TrpcRuntime<TrpcRequestContext>;
  readonly #namespaces: Record<string, TrpcNamespace> = {};
  /** Each mounted procedure's declared kind, by its dotted path. */
  readonly #procedureKinds = new Map<string, TrpcContractKind>();
  /** Each mounted query's declaration, by its dotted path; its schema hash is read from it. */
  readonly #queries = new Map<string, TrpcContractMember>();
  readonly #options: Parameters<typeof TrpcHost.create>[0];
  /** One request's decisions, by the request itself: never shared with the next one. */
  readonly #decisions = new WeakMap<TrpcRequestLike, Authorize>();
  /** One request's session version, by its context: read once however often it is asked. */
  readonly #sessionVersionReads = new WeakMap<TrpcRequestContext, Promise<number>>();
  #composed: AnyTRPCRouter | undefined;

  private constructor(options: Parameters<typeof TrpcHost.create>[0]) {
    this.#options = options;
    this.#logger = options.logger ?? createLogger("langwatch:api:trpc");

    this.#root = TrpcRootDefinition.forContext<TrpcRequestContext>().create({
      errorFormatter: createTrpcErrorFormatter({
        causePayload: options.errorCausePayload ?? { payloadFor: () => null },
        traceIds: trpcFailureTraceIds,
      }),
    });

    const policy = createTrpcRuntimePolicy<TrpcRequestContext, TrpcRequestContext>(this.#root, {
      identity: {
        authenticate: (ctx) => {
          (ctx as TrpcRequestContext).actor();

          return ctx as TrpcRequestContext;
        },
        actor: (ctx) => {
          const context = ctx as TrpcRequestContext;
          const actor = context.tryActor?.();
          if (!actor) return void 0;

          const impersonatorId = context.session?.user.impersonator?.id;

          return impersonatorId ? { id: actor.id, impersonatorId } : actor;
        },
      },
      audit: { record: (entry) => this.#record(entry) },
      errorReporting: {
        // The "trpc call" record already carries the failure at error level
        // (path, status, duration, error). A second "tRPC call failed" line for the
        // same call only doubled the volume, so reporting adds nothing here.
        capture: () => void 0,
        asError: (failure: unknown): Error =>
          failure instanceof Error ? failure : new Error(String(failure)),
      },
      // This surface re-raises no cause with a code of its own.
      causes: { translate: () => void 0 },
      // Main's refusal budget counts against the process limiter the throttle already holds.
      refusalAudit: options.throttle
        ? { limiter: options.throttle.limiter, logger: this.#logger }
        : undefined,
    });

    this.#runtime = createTrpcRuntime<TrpcRequestContext>({
      root: this.#root as Parameters<typeof createTrpcRuntime<TrpcRequestContext>>[0]["root"],
      procedure: policy.authProtectedProcedure,
      anonymousProcedure: this.#root.procedure,
      members: this.#members(options),
    });
  }

  /** One declared namespace on this root. The process's own middleware context comes first. */
  mount(
    declaration: MountableTransport,
    app: () => unknown,
    options?: FeatureTrpcMountOptions,
  ): TrpcNamespace {
    if (this.#composed) {
      throw new Error("The tRPC root was composed; a namespace can no longer be mounted on it.");
    }

    const trpcDeclaration = asTrpcRouterDeclaration(declaration);
    const namespace = trpcDeclaration.namespace;

    const mounted = this.#runtime.mount(trpcDeclaration, () => app(), {
      middlewareContext: [
        ...this.#processContext(),
        ...((options?.middlewareBindings ??
          []) as readonly TrpcMiddlewareContextBinding<TrpcRequestContext>[]),
      ],
    });

    this.#namespaces[namespace] = mounted;
    for (const [name, member] of Object.entries(trpcDeclaration.contract.members)) {
      this.#procedureKinds.set(`${namespace}.${name}`, member.kind);
      if (member.kind === "query") this.#queries.set(`${namespace}.${name}`, member);
    }

    return mounted;
  }

  /**
   * The root over every namespace, composed on first read: every namespace
   * has mounted by the time anything asks.
   */
  get router(): AnyTRPCRouter {
    this.#composed ??= this.#runtime.router(this.#namespaces) as AnyTRPCRouter;

    return this.#composed;
  }

  /**
   * What kind of procedure this root serves at a dotted path. The stream lane
   * asks BEFORE it builds a caller, because a path it will not serve should
   * cost neither a session nor a context.
   */
  procedureTypeAt(path: string): TrpcContractKind | undefined {
    return this.#procedureKinds.get(path);
  }

  /** The schema hash header of the query at a dotted path; none for anything else. */
  schemaHashHeaders(input: { path: string }): Readonly<Record<string, string>> {
    const query = this.#queries.get(input.path);

    return query ? { [SCHEMA_HASH_HEADER]: schemaHashOf(query) } : {};
  }

  /** A failed call's `Retry-After`, from its handled cause's wait as on REST; none otherwise. */
  retryAfterHeaders(input: {
    errors: readonly { cause?: unknown }[];
  }): Readonly<Record<string, string>> {
    const retryAfter = input.errors.map(({ cause }) => retryAfterOf(cause)).find(Boolean);

    return retryAfter ? { "Retry-After": retryAfter } : {};
  }

  /** The caller's session version header; none for an anonymous caller or an unreadable store. */
  async sessionVersionHeaders(input: {
    context: () => Promise<TrpcRequestContext>;
  }): Promise<Readonly<Record<string, string>>> {
    const versions = this.#options.sessionVersions;
    if (!versions) return {};
    // A context that fails is the procedure's failure to answer, never the stamp's.
    const context = await input.context().catch(() => void 0);
    const userId = context?.tryActor()?.id;
    if (!context || !userId) return {};
    try {
      let read = this.#sessionVersionReads.get(context);
      if (!read) {
        read = versions.getSessionVersion({ userId });
        this.#sessionVersionReads.set(context, read);
      }
      return { [SESSION_VERSION_HEADER]: String(await read) };
    } catch (error) {
      this.#logger.warn(
        { error },
        "The session version could not be read; this answer carries none",
      );
      return {};
    }
  }

  /** One request, resolved into the context every procedure reads. */
  async context(input: {
    request: Request;
    /** Resolved ONCE at the door, behind this deployment's own proxies. */
    address?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<TrpcRequestContext> {
    const { request, address, signal } = input;
    const caller = await this.#options.sessions.read(request);
    const session = sessionOf(caller);
    const authenticated = session ? { id: session.user.id } : null;

    const req: TrpcRequestLike = {
      headers: Object.fromEntries(request.headers),
      ...(address ? { socket: { remoteAddress: address } } : {}),
    };

    return {
      req,
      permissionChecked: false,
      session,
      ...(signal ? { signal } : {}),
      actor: () => {
        if (!authenticated) throw new TRPCError({ code: "UNAUTHORIZED" });

        return authenticated;
      },
      tryActor: () => authenticated ?? void 0,
      clientIp: () => address,
    };
  }

  /**
   * What this process knows about a caller that no module can. The two contexts
   * the tRPC toolkit publishes are bound for EVERY namespace, because they
   * describe the request rather than the feature answering it.
   */
  #processContext(): readonly TrpcMiddlewareContextBinding<TrpcRequestContext>[] {
    return [
      bindTrpcMiddlewareContext(
        browserSessionContext,
        (ctx: TrpcRequestContext) => ctx.session?.sessionId ?? null,
      ),
      bindTrpcMiddlewareContext(browserSessionWindowContext, (ctx: TrpcRequestContext) =>
        ctx.session?.sessionId
          ? {
              id: ctx.session.sessionId,
              startedAt: ctx.session.startedAt ?? null,
              expiresAt: ctx.session.expiresAt ?? null,
            }
          : null,
      ),
      bindTrpcMiddlewareContext(
        callerAddressContext,
        (ctx: TrpcRequestContext) => ctx.clientIp() ?? null,
      ),
      ...(this.#options.middlewareContext ?? []),
    ];
  }

  /**
   * The decisions a request is authorized through (policy.ts `forRequest`): a batch asking one
   * question on one scope asks authz once. A caller with no request asks authz directly.
   */
  #decisionsFor(ctx: Pick<TrpcRequestContext, "req">): Authorize {
    if (!ctx.req) return this.#options.authz;
    const known = this.#decisions.get(ctx.req);
    if (known) return known;
    const decisions = decidingOnce(this.#options.authz);
    this.#decisions.set(ctx.req, decisions);

    return decisions;
  }

  #members(options: Parameters<typeof TrpcHost.create>[0]): TrpcRuntimeMembers<TrpcRequestContext> {
    return {
      identity: {
        caller: (ctx) => {
          const actor = ctx.tryActor?.();
          const impersonatorId = ctx.session?.user.impersonator?.id;

          return {
            actor: actor
              ? {
                  type: "user" as const,
                  id: actor.id,
                  ...(impersonatorId ? { impersonatorId } : {}),
                }
              : null,
            ...(ctx.session ? { browserSession: { id: ctx.session.sessionId ?? null } } : {}),
          };
        },
      },
      authorization: {
        forRequest: (ctx, options) =>
          options?.recheck ? decidingAgain(this.#options.authz) : this.#decisionsFor(ctx),
      },
      denials: DENIALS,
      ...(options.entitlements ? { entitlements: options.entitlements } : {}),
      ...(options.throttle ? { throttle: throttleOf(options.throttle) } : {}),
      audit: {
        record: (entry) => this.#record(entry),
        redact: ({ procedure, args }) => redactAuditArgs({ input: args, action: procedure }),
        exempt: (procedure) => isAuditLogExempt(procedure),
        ...this.#organizationOf(options.audit),
      },
      errors: {
        // Same as the legacy host: the "trpc call" record carries the failure.
        report: () => void 0,
        asError: (failure) => (failure instanceof Error ? failure : new Error(String(failure))),
        translate: () => void 0,
      },
    };
  }

  /**
   * Where a declared audit target is resolved. A process with no sink writes no row, so it
   * resolves nothing; a sink that cannot answer leaves the port absent and the mount refuses.
   */
  #organizationOf(
    audit: TrpcAuditSink | undefined,
  ): Pick<TrpcRuntimeMembers<TrpcRequestContext>["audit"], "organizationOf"> {
    if (!audit) return { organizationOf: async () => null };

    const organizationOf = audit.organizationOf?.bind(audit);

    return organizationOf ? { organizationOf: async (scope) => organizationOf(scope) } : {};
  }

  /**
   * One mutation on the deployment's trail. A build that installed no audit
   * sink says so once per call rather than dropping the row silently.
   */
  async #record(entry: TrpcAuditEntry): Promise<void> {
    const audit = this.#options.audit;

    if (!audit) {
      this.#logger.warn(
        { trail: "audit-log", action: entry.action },
        "A mutation went unrecorded: this process installed no audit-log module",
      );

      return;
    }

    const scopes = auditScopeIds(entry.args);
    const organizationId = entry.organizationId ?? scopes.organizationId;
    const projectId = entry.projectId ?? scopes.projectId;
    const actorUserId = entry.metadata?.impersonatorId;
    const ipAddress = entry.req?.socket?.remoteAddress;
    const userAgent = entry.req?.headers["user-agent"];

    await audit.record({
      userId: entry.userId,
      action: entry.action,
      ...(entry.args === void 0 ? {} : { args: entry.args }),
      ...(organizationId === void 0 ? {} : { organizationId }),
      ...(projectId === void 0 ? {} : { projectId }),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.targetKind === void 0 ? {} : { targetKind: entry.targetKind }),
      ...(entry.targetId === void 0 ? {} : { targetId: entry.targetId }),
      ...(entry.metadata === void 0 ? {} : { metadata: entry.metadata }),
      ...(actorUserId ? { actorUserId } : {}),
      ...(ipAddress ? { ipAddress } : {}),
      ...(userAgent ? { userAgent } : {}),
    });
  }
}

/**
 * The same decisions, each distinct question asked once and its answer shared. `Required`
 * keeps a member added to `Authorize` from compiling here until it is forwarded.
 */
function decidingOnce(authz: Authorize): Required<Authorize> {
  const decisions = new Map<string, Promise<PermissionDecision>>();
  const lineages = new Map<string, Promise<AuthzScopeLineageResult>>();
  const platform = new Map<string, Promise<PlatformDecision>>();
  const organizations = new Map<string, Promise<string | null>>();
  const secondFactors = new Map<string, Promise<void>>();
  const emailConfirmations = new Map<string, Promise<void>>();
  const reviews = new Map<string, Promise<void>>();
  const kinds = new Map<string, Promise<string | null>>();

  return {
    getDecision: (input) =>
      askOnce(decisions, `one:${JSON.stringify(input)}`, () => authz.getDecision(input)),
    getProjectAnyDecision: (input) =>
      askOnce(decisions, `any:${JSON.stringify(input)}`, () => authz.getProjectAnyDecision(input)),
    // Lineage reads only the three scope ids, so they alone are the question.
    checkScopeLineage: (input) =>
      askOnce(lineages, JSON.stringify([input.organizationId, input.teamId, input.projectId]), () =>
        authz.checkScopeLineage(input),
      ),
    getPlatformDecision: (input) =>
      askOnce(platform, JSON.stringify(input), () => authz.getPlatformDecision(input)),
    organizationOf: (scope) =>
      askOnce(organizations, `${scope.tier}:${scope.id}`, () => authz.organizationOf(scope)),
    // A batch over one scope asks the organization's requirement once, refusal included.
    assertSecondFactor: (input) =>
      askOnce(
        secondFactors,
        JSON.stringify([input.userId, input.sessionId, input.scope.tier, input.scope.id]),
        () => authz.assertSecondFactor(input),
      ),
    projectKindOf: (projectId) => askOnce(kinds, projectId, () => authz.projectKindOf(projectId)),
    // A batch asks about one person (or one key's project or organization) once (ADR-220).
    assertEmailConfirmed: (input) =>
      askOnce(
        emailConfirmations,
        JSON.stringify([input.userId, input.projectId, input.organizationId]),
        () => authz.assertEmailConfirmed(input),
      ),
    // A batch asks about one person, or one organization's members, once per way a failed read
    // answers (a credential mint holds) and per gate (the runner's), refusal included.
    assertReviewSettled: (input) =>
      askOnce(
        reviews,
        `${"userId" in input ? `user:${input.userId}` : `organization:${input.organizationId}`}` +
          `:${input.failClosed ? "closed" : "open"}:${input.runsCode ? "runner" : "any"}`,
        () => authz.assertReviewSettled(input),
      ),
    // Each proof names its route, so one is minted per procedure, never shared.
    authorization: (input) => authz.authorization(input),
  };
}

/** An open stream's turn: asked afresh, and marked so that staying on a page is no new look. */
function decidingAgain(authz: Authorize): Authorize {
  return {
    ...decidingOnce(authz),
    getDecision: (input) => authz.getDecision({ ...input, recheck: true }),
    getProjectAnyDecision: (input) => authz.getProjectAnyDecision({ ...input, recheck: true }),
  };
}

function askOnce<T>(
  asked: Map<string, Promise<T>>,
  key: string,
  ask: () => Promise<T>,
): Promise<T> {
  const known = asked.get(key);
  if (known) return known;
  const answer = ask();
  asked.set(key, answer);

  return answer;
}

/** The session a resolved caller stands for, in the shape procedures read. */
function sessionOf(caller: SessionCaller | null): TrpcSession | null {
  if (!caller?.userId) return null;

  return {
    user: {
      id: caller.userId,
      name: caller.name ?? null,
      email: caller.email ?? null,
      image: caller.image ?? null,
      ...(caller.impersonator?.id
        ? {
            impersonator: {
              id: caller.impersonator.id,
              name: caller.impersonator.name ?? null,
              email: caller.impersonator.email ?? null,
              image: caller.impersonator.image ?? null,
            },
          }
        : {}),
    },
    ...(caller.sessionId ? { sessionId: caller.sessionId } : {}),
    ...(caller.sessionStartedAt ? { startedAt: caller.sessionStartedAt } : {}),
    ...(caller.sessionExpiresAt ? { expiresAt: caller.sessionExpiresAt } : {}),
  };
}

/**
 * The surface's one throttle: the caller is the actor the check resolved or the
 * address the request came from, and the counting is the process limiter's.
 */
function throttleOf(config: {
  limiter: RateLimiter;
  policies: Readonly<Record<string, TrpcThrottlePolicy>>;
}): TrpcThrottle<TrpcRequestContext> {
  return {
    policyFor: ({ procedure }) => Promise.resolve(config.policies[procedure]),
    principalOf: (ctx) => ctx.tryActor()?.id ?? ctx.clientIp() ?? "anonymous",
    check: ({ key, policy }) => config.limiter.check(key, policy),
  };
}

/** A tRPC declaration as the kernel hands it over, or the wiring bug that it is not one. */
function asTrpcRouterDeclaration(
  declaration: MountableTransport,
): TrpcRouterDeclaration<unknown, TrpcContract> {
  if (!isTrpcRouterDeclaration(declaration)) {
    throw new Error("A declaration that is not a tRPC router reached the tRPC surface.");
  }
  if (declaration.namespace.length === 0) {
    throw new Error("A tRPC declaration reached the tRPC surface with no namespace.");
  }
  return declaration;
}

function isTrpcRouterDeclaration(
  value: MountableTransport,
): value is TrpcRouterDeclaration<unknown, TrpcContract> {
  return (
    "protocol" in value &&
    value.protocol === "trpc" &&
    "namespace" in value &&
    typeof value.namespace === "string" &&
    "router" in value &&
    typeof value.router === "function" &&
    "contract" in value &&
    typeof value.contract === "object" &&
    value.contract !== null &&
    "members" in value.contract &&
    typeof value.contract.members === "object"
  );
}
