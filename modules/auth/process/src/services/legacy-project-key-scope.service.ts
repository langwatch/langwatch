import {
  INGESTION_PERMISSIONS,
  LEGACY_PROJECT_KEY_LOG_WINDOW_MS,
  LEGACY_PROJECT_KEY_LOGGER_NAME,
  LegacyProjectKeyIngestionOnlyError,
  legacyProjectKeyScopeFlagSchema,
  legacyProjectKeyUseLines,
  legacyProjectKeyUseSpanAttributes,
  legacyProjectKeyUseWindowKey,
  type LegacyProjectKeyUse,
  type ApiKeyApi,
  type LegacyProjectKeyUseDecision,
} from "@langwatch/api-key-contract";
import type { AuthzPermission } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  legacyProjectKeyHasFullAccess,
  legacyProjectKeyScopeEnforced,
  type FeatureFlagApi,
} from "@langwatch/feature-flag-contract";
import { createLogger, createWarnThrottle, type Logger } from "@langwatch/observability";
import { trace } from "@opentelemetry/api";

/** The project a legacy key is, as far as its scope is concerned. */
type LegacyKeyProject = Readonly<{ id: string; organizationId: string }>;

/** One legacy key request: its project, the permission asked, and the route that asked it. */
type LegacyKeyAsk = Readonly<{
  project: LegacyKeyProject;
  /** Null on a route that only identifies the caller. */
  permission: AuthzPermission | null;
  /** `METHOD /path/:param`, never the concrete URL. */
  route: string;
  routeScopes?: readonly string[] | undefined;
}>;

/** A refusal, and whether it is a personal project's own key that was refused. */
type LegacyKeyRefusal = Readonly<{
  error: LegacyProjectKeyIngestionOnlyError;
  personalProject: boolean;
}>;

type LegacyKeyAuthz = Pick<AuthzApi, "findClosedPersonalProjects">;
/** Where a personal project's refused key is remembered for its owner (project ADR-002). */
type LegacyKeyRefusals = Pick<ApiKeyApi, "recordLegacyKeyRefusal">;

/**
 * A legacy key holds ingestion, a route naming a scope flag that lists its project, and all on
 * full access. Anything else is allowed and logged, or refused on an enforced project. In a closed
 * personal project it holds ingestion alone (modules/auth/specs/legacy-project-key-scope.feature).
 */
export class LegacyProjectKeyScopeService {
  static create(peers: {
    authz: LegacyKeyAuthz;
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    refusals: LegacyKeyRefusals;
    logger?: Pick<Logger, "info" | "warn" | "error">;
    now?: () => number;
  }): LegacyProjectKeyScopeService {
    return new LegacyProjectKeyScopeService({
      authz: peers.authz,
      featureFlags: peers.featureFlags,
      refusals: peers.refusals,
      logger: peers.logger ?? createLogger(LEGACY_PROJECT_KEY_LOGGER_NAME),
      now: peers.now ?? Date.now,
    });
  }

  /** One line per project, route and permission per window: the census needs presence. */
  private readonly window = createWarnThrottle(LEGACY_PROJECT_KEY_LOG_WINDOW_MS);

  private readonly authz: LegacyKeyAuthz;
  private readonly featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  private readonly refusals: LegacyKeyRefusals;
  private readonly logger: Pick<Logger, "info" | "warn" | "error">;
  private readonly now: () => number;

  private constructor(deps: {
    authz: LegacyKeyAuthz;
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    refusals: LegacyKeyRefusals;
    logger: Pick<Logger, "info" | "warn" | "error">;
    now: () => number;
  }) {
    this.authz = deps.authz;
    this.featureFlags = deps.featureFlags;
    this.refusals = deps.refusals;
    this.logger = deps.logger;
    this.now = deps.now;
  }

  /** Whether the key holds what the route asks; a route's real refusal is remembered, a probe's
   *  is not. */
  async holds(input: LegacyKeyAsk & { rememberRefusal?: boolean | undefined }): Promise<boolean> {
    const refusal = await this.#findRefusal(input);
    if (refusal?.personalProject && input.rememberRefusal) this.#remember(input.project);
    return refusal === null;
  }

  /** Not awaited: the refusal is never slower, and never fails, for want of the record. */
  #remember(project: LegacyKeyProject): void {
    this.refusals.recordLegacyKeyRefusal({ projectId: project.id }).catch((error: unknown) => {
      this.logger.error({ error, projectId: project.id }, "a legacy key refusal was not recorded");
    });
  }

  /** Refuses what the key does not hold, in the words that fit its project. */
  async assertHolds(input: LegacyKeyAsk): Promise<void> {
    const refusal = await this.#findRefusal(input);
    if (!refusal) return;
    if (refusal.personalProject) this.#remember(input.project);
    throw refusal.error;
  }

  /** A closed personal project answers first; then only the scope flags the route names are read,
   *  full access, and enforcement. */
  async #findRefusal(input: LegacyKeyAsk): Promise<LegacyKeyRefusal | null> {
    const { project, permission, routeScopes = [] } = input;
    if (permission !== null && INGESTION_PERMISSIONS.includes(permission)) return null;

    const asked = permission === null ? {} : { permission };
    if (await this.#isClosed(project)) {
      this.#record(input, { outsideScope: true, enforced: true });
      return {
        error: new LegacyProjectKeyIngestionOnlyError({ ...asked, personalProject: true }),
        personalProject: true,
      };
    }

    for (const scope of routeScopes) {
      const flag = legacyProjectKeyScopeFlagSchema.parse(scope);
      if (await this.featureFlags.isEnabled(flag, this.#target(project))) {
        this.#record(input, { outsideScope: false, grantedBy: flag });
        return null;
      }
    }

    if (await legacyProjectKeyHasFullAccess({ featureFlags: this.featureFlags, project })) {
      return null;
    }

    const enforced = await legacyProjectKeyScopeEnforced({
      featureFlags: this.featureFlags,
      project,
    });
    this.#record(input, { outsideScope: true, enforced });

    return enforced
      ? { error: new LegacyProjectKeyIngestionOnlyError(asked), personalProject: false }
      : null;
  }

  /** A route that asks no permission names no scope flag: full access opens it, or report-only. */
  async assertMayIdentify(input: Omit<LegacyKeyAsk, "permission" | "routeScopes">): Promise<void> {
    await this.assertHolds({ ...input, permission: null });
  }

  /** The key names nobody, so it is never an owner's or an overseer's: a personal project is closed
   *  to it. */
  async #isClosed(project: LegacyKeyProject): Promise<boolean> {
    const closed = await this.authz.findClosedPersonalProjects({
      organizationId: project.organizationId,
      projectIds: [project.id],
      asker: { type: "anonymous" },
    });
    return closed.size > 0;
  }

  #record(ask: LegacyKeyAsk, decision: LegacyProjectKeyUseDecision): void {
    const use: LegacyProjectKeyUse = {
      projectId: ask.project.id,
      organizationId: ask.project.organizationId,
      route: ask.route,
      permission: ask.permission,
      routeScopes: ask.routeScopes ?? [],
    };
    trace.getActiveSpan()?.setAttributes(legacyProjectKeyUseSpanAttributes({ use, decision }));
    const suppressed = this.window.claim({
      key: legacyProjectKeyUseWindowKey(use),
      now: this.now(),
    });
    if (suppressed === undefined) return;
    for (const line of legacyProjectKeyUseLines({ use, decision, suppressed })) {
      this.logger[line.level](line.fields, line.message);
    }
  }

  #target(project: LegacyKeyProject) {
    return {
      kind: "project",
      projectId: project.id,
      organizationId: project.organizationId,
    } as const;
  }
}
