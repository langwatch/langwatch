import {
  type ApiKeyApi,
  LEGACY_PROJECT_KEY_LOG_WINDOW_MS,
  LEGACY_PROJECT_KEY_LOGGER_NAME,
  legacyProjectKeyUseLines,
  legacyProjectKeyUseSpanAttributes,
  legacyProjectKeyUseWindowKey,
  type LegacyProjectKeyUse,
  type ResolvedApiKeyCredential,
} from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  legacyProjectKeyHasFullAccess,
  legacyProjectKeyScopeEnforced,
  type FeatureFlagApi,
} from "@langwatch/feature-flag-contract";
import { createLogger, createWarnThrottle, type Logger } from "@langwatch/observability";
import { isAggregateProjectKind, type ProjectIdentity } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";
import { trace } from "@opentelemetry/api";

/** What the legacy key lines name the hosted MCP as; it asks no permission. */
const HOSTED_MCP_ROUTE = "MCP /mcp";

/** As the REST door lists them (`api-rest-credentials.service.ts`): the organization's first 50. */
const REACHABLE_PROJECTS_LISTED = 50;

type LookupApiKeys = Pick<
  ApiKeyApi,
  | "findResolvedToken"
  | "resolveOrganizationToken"
  | "getOrgProjects"
  | "markUsed"
  | "recordLegacyKeyRefusal"
>;
type LookupAuthz = Pick<AuthzApi, "findClosedPersonalProjects">;

/**
 * A key read: the live project it belongs to, a legacy key whose project keeps it to ingestion, as
 * every personal project does (ADR-272), an API key reaching several projects that names none (the
 * ones it reaches listed), or an unknown key the caller refuses.
 */
export type McpLiveProjectLookup =
  | { kind: "live"; project: { id: string; teamId: string } }
  | { kind: "ingestion_only"; personalProject: boolean }
  | { kind: "project_required"; projects: readonly { id: string; name: string }[] }
  | { kind: "unknown" };

/**
 * The project an MCP bearer key belongs to, resolved by the api-key module's one lookup, the
 * same one the REST door asks, so an API key and a legacy project key answer here as there.
 */
export class ProjectMcpProjectLookupService {
  readonly #apiKeys: LookupApiKeys;
  readonly #authorization: LookupAuthz;
  readonly #featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  readonly #logger: Pick<Logger, "info" | "warn" | "error">;
  /** One legacy key line per project per window in this process. */
  readonly #window = createWarnThrottle(LEGACY_PROJECT_KEY_LOG_WINDOW_MS);

  private constructor({
    apiKeys,
    authorization,
    featureFlags,
    logger,
  }: {
    apiKeys: LookupApiKeys;
    authorization: LookupAuthz;
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    logger: Pick<Logger, "info" | "warn" | "error">;
  }) {
    this.#apiKeys = apiKeys;
    this.#authorization = authorization;
    this.#featureFlags = featureFlags;
    this.#logger = logger;
  }

  static create({
    apiKeys,
    authorization,
    featureFlags,
    logger = createLogger(LEGACY_PROJECT_KEY_LOGGER_NAME),
  }: {
    apiKeys: LookupApiKeys;
    authorization: LookupAuthz;
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    logger?: Pick<Logger, "info" | "warn" | "error">;
  }): ProjectMcpProjectLookupService {
    return new ProjectMcpProjectLookupService({ apiKeys, authorization, featureFlags, logger });
  }

  /**
   * `projectId` is the one the client named (X-Project-Id), as the REST door reads it.
   * `listReachable: false` asks liveness only: a key reaching several projects lists none.
   */
  async resolveLiveProjectByApiKey(input: {
    apiKey: string;
    projectId?: string | undefined;
    listReachable?: boolean | undefined;
  }): Promise<McpLiveProjectLookup> {
    const projectId = input.projectId ?? null;
    const resolved = await this.#apiKeys.findResolvedToken({ token: input.apiKey, projectId });
    if (!resolved) {
      return this.#unresolved({
        token: input.apiKey,
        projectId,
        listReachable: input.listReachable ?? true,
      });
    }
    // ADR-144 decision 7: an aggregate accepts no key, its own included.
    if (isAggregateProjectKind(resolved.project.kind)) return { kind: "unknown" };
    if (resolved.type === "legacyProjectKey") return this.#legacyKeyLookup(resolved.project);
    // ADR-202: a staff key passes the staff gate on every request, and this server has none.
    if (resolved.isStaffAccessKey) return { kind: "unknown" };
    // As REST answers a project the key cannot reach: unknown, naming nothing about it.
    const closed = await this.#closedToKey({ key: resolved, projects: [resolved.project] });
    if (closed.size > 0) return { kind: "unknown" };

    this.#apiKeys.markUsed({ id: resolved.apiKeyId });
    return { kind: "live", project: { id: resolved.project.id, teamId: resolved.project.teamId } };
  }

  /** As the REST door answers it: a live key naming no project is told the ones it reaches. */
  async #unresolved(input: {
    token: string;
    projectId: string | null;
    listReachable: boolean;
  }): Promise<McpLiveProjectLookup> {
    if (input.projectId) return { kind: "unknown" };
    const key = await this.#apiKeys.resolveOrganizationToken({ token: input.token });
    if (!key.ok) return { kind: "unknown" };
    if (key.resolved.isStaffAccessKey) return { kind: "unknown" };
    if (!input.listReachable) return { kind: "project_required", projects: [] };

    const projects = await this.#apiKeys.getOrgProjects({
      organizationId: key.resolved.organizationId,
    });
    const resolvedEach = await Promise.all(
      projects
        .slice(0, REACHABLE_PROJECTS_LISTED)
        .map((project) =>
          this.#apiKeys.findResolvedToken({ token: input.token, projectId: project.id }),
        ),
    );
    const reachable = resolvedEach.flatMap(reachableProject);
    const closed = await this.#closedToKey({
      key: { apiKeyId: key.resolved.apiKeyId, organizationId: key.resolved.organizationId },
      projects: reachable,
    });
    return {
      kind: "project_required",
      projects: reachable.filter(({ id }) => !closed.has(id)).map(({ id, name }) => ({ id, name })),
    };
  }

  /** Other people's personal projects this key may not look inside, asked with the key as asker. */
  async #closedToKey(input: {
    key: Readonly<{ apiKeyId: string; organizationId: string }>;
    projects: readonly Readonly<{ id: string; isPersonal: boolean }>[];
  }): Promise<ReadonlySet<string>> {
    const personal = input.projects.filter(({ isPersonal }) => isPersonal).map(({ id }) => id);
    if (personal.length === 0) return new Set();
    return this.#authorization.findClosedPersonalProjects({
      organizationId: input.key.organizationId,
      projectIds: personal,
      asker: { type: "apiKey", id: input.key.apiKeyId },
    });
  }

  async #legacyKeyLookup(identity: ProjectIdentity): Promise<McpLiveProjectLookup> {
    if (await this.#isClosed(identity)) {
      this.#recordOutsideScope({ project: identity, enforced: true });
      this.#rememberRefusal(identity);
      return { kind: "ingestion_only", personalProject: true };
    }

    const live = { kind: "live", project: { id: identity.id, teamId: identity.teamId } } as const;
    // The bearer is the project's legacy key: past ingestion unless full access, so it is logged,
    // and refused once its project is enforced.
    const flags = { featureFlags: this.#featureFlags, project: identity };
    if (await legacyProjectKeyHasFullAccess(flags)) return live;
    const enforced = await legacyProjectKeyScopeEnforced(flags);
    this.#recordOutsideScope({ project: identity, enforced });

    return enforced ? { kind: "ingestion_only", personalProject: false } : live;
  }

  /** Not awaited, as on the REST door: the refusal is never slower, and never fails, for it. */
  #rememberRefusal({ id }: { id: string }): void {
    this.#apiKeys.recordLegacyKeyRefusal({ projectId: id }).catch((error: unknown) => {
      this.#logger.error({ error, projectId: id }, "a legacy key refusal was not recorded");
    });
  }

  /** The key names nobody, so a personal project is closed to it whatever the flags say. */
  async #isClosed({ id, organizationId }: { id: string; organizationId: string }) {
    const closed = await this.#authorization.findClosedPersonalProjects({
      organizationId,
      projectIds: [id],
      asker: { type: "anonymous" },
    });
    return closed.size > 0;
  }

  #recordOutsideScope(input: {
    project: Readonly<{ id: string; organizationId: string }>;
    enforced: boolean;
  }): void {
    const use: LegacyProjectKeyUse = {
      projectId: input.project.id,
      organizationId: input.project.organizationId,
      route: HOSTED_MCP_ROUTE,
      permission: null,
      routeScopes: [],
    };
    const decision = { outsideScope: true, enforced: input.enforced } as const;
    trace.getActiveSpan()?.setAttributes(legacyProjectKeyUseSpanAttributes({ use, decision }));
    const suppressed = this.#window.claim({
      key: legacyProjectKeyUseWindowKey(use),
      now: nowInstant().epochMilliseconds,
    });
    if (suppressed === undefined) return;
    for (const line of legacyProjectKeyUseLines({ use, decision, suppressed })) {
      this.#logger[line.level](line.fields, line.message);
    }
  }
}

function reachableProject(
  resolved: ResolvedApiKeyCredential | null,
): { id: string; name: string; isPersonal: boolean }[] {
  if (resolved?.type !== "apiKey" || isAggregateProjectKind(resolved.project.kind)) return [];
  const { id, name, isPersonal } = resolved.project;
  return [{ id, name, isPersonal }];
}
