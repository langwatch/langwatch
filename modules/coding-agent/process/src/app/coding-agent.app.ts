import { AuditLogApi } from "@langwatch/audit-log-contract";
import type { Authorization } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  type CodingAgentSessionLookupInput,
  CodingAgentApi as CodingAgentApiToken,
  type CodingAgentPullRequestUsageRead,
  type CodingAgentViewer,
  type CodingAgentApi,
  type CodingAgentGithubConnection,
  type CodingAgentPersonalPullRequestUsage,
  type CodingAgentPersonalPullRequestUsageInput,
  type CodingAgentPullRequestDetail,
  type CodingAgentPullRequestUsage,
  type CodingAgentRecentSessionsInput,
  type CodingAgentSession,
  type CodingAgentSessionLastTurn,
  type CodingAgentSessionEvent,
  type CodingAgentSessionEventsInput,
  type CodingAgentSessionListRow,
  type CodingAgentSessionsListInput,
  type CodingAgentSessionCursor,
  type CodingAgentUsageCount,
  type CodingAgentDailySessionCount,
  type CodingAgentUsageTotals,
  type CodingAgentUsageTotalsInput,
  type CodingAgentTracePullRequestInput,
  type CodingAgentTracePullRequestLink,
  type CodingAgentTranscript,
  codingAgentTranscriptSchema,
  type ContributeSpanFactsCommandData,
  type CodingAgentSessionEventsPage,
  type CodingAgentSessionEventsPageInput,
  type CodingAgentServerConfig,
  codingAgentConfig,
} from "@langwatch/coding-agent-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import type { EventingCommands, OwnEventStore, RetentionPolicyResolver } from "@langwatch/eventing";
import { GithubApi, GithubPullRequestNotMappedError } from "@langwatch/github-contract";
import { ValidationError } from "@langwatch/handled-error";
import { MetricApi } from "@langwatch/metric-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { credentialsSecret, sessionSecret } from "@langwatch/secrets";
import {
  TraceApi,
  type TraceSessionGroupsInput,
  type TracesSessionsPage,
} from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";

import {
  type CodingAgentProcessingPipeline,
  EventingCodingAgentProcessingAdapter,
} from "../eventing/coding-agent-processing.pipeline.ts";
import {
  buildCodingAgentProjectMilestonesPipeline,
  type CodingAgentProjectMilestonesDefinition,
} from "../eventing/coding-agent-project-milestones.pipeline.ts";
import type { CodingAgentTraceErasurePipeline } from "../eventing/coding-agent-trace-erasure.pipeline.ts";
import type { CodingAgentRepositories } from "../repositories/coding-agent.repositories.ts";
import {
  gatePullRequestSessionTitles,
  gateSessionListCost,
  gateSessionListTitles,
  gateSessionTitle,
} from "../rules/coding-agent-gates.rules.ts";
import { repositoryKeyOfWith } from "../rules/coding-agent-repository-key.rules.ts";
import {
  encodeSessionCursor,
  readSessionCursor,
} from "../rules/coding-agent-session-cursor.rules.ts";
import { CodingAgentCallerScopeService } from "../services/coding-agent-caller-scope.service.ts";
import { SystemCodingAgentClockService } from "../services/coding-agent-clock.service.ts";
import { CodingAgentCommandDispatcherService } from "../services/coding-agent-command-dispatcher.service.ts";
import { GovernanceCodingAgentBillingService } from "../services/coding-agent-cost-attribution.service.ts";
import { OtelCodingAgentCostMetricsService } from "../services/coding-agent-cost-metrics.service.ts";
import { CodingAgentProjectMilestonesService } from "../services/coding-agent-project-milestones.service.ts";
import { CodingAgentProjectionPersistenceService } from "../services/coding-agent-projection-persistence.service.ts";
import { CodingAgentReceivedFactsService } from "../services/coding-agent-received-facts.service.ts";
import { CodingAgentScopeDirectoryService } from "../services/coding-agent-scope-directory.service.ts";
import { CodingAgentScopePermissionsService } from "../services/coding-agent-scope-permissions.service.ts";
import type { CodingAgentScopeCaller } from "../services/coding-agent-scope-permissions.service.ts";
import { CodingAgentSessionFactsService } from "../services/coding-agent-session-facts.service.ts";
import { CodingAgentSessionGroupsReadService } from "../services/coding-agent-session-groups-read.service.ts";
import { CodingAgentTraceErasureService } from "../services/coding-agent-trace-erasure.service.ts";
import { CodingAgentViewerVisibilityService } from "../services/coding-agent-viewer-visibility.service.ts";
import type { CodingAgentViewerVisibilityReader } from "../services/coding-agent-viewer-visibility.service.ts";
import {
  type CodingAgentSessionService,
  CodingAgentFeatureService,
} from "../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../services/model-catalog-cost-estimator.service.ts";

/**
 * The caller's permission cut over an organization: which projects they may
 * read, which of those they may also price, and how each is named. Derived
 * from the service's own input rather than restated, so the two cannot drift.
 */
type CodingAgentCallerScope = Pick<
  CodingAgentPersonalPullRequestUsageInput,
  "permittedProjectIds" | "costProjectIds" | "projects"
>;

/** Who a cross-project read is answered for. */
interface CodingAgentCaller {
  readonly id: string;
  /** The operator acting as this person, when one is. */
  readonly impersonatorId?: string;
}

/** One pull request, addressed the way both doors address it. */
interface CodingAgentPullRequestRef {
  projectId: string;
  repositoryHost: string;
  repositoryFullName: string;
  prNumber: number;
}

/** The scope reads the module answers through its project and authorization peers. */
interface CodingAgentScopeReads {
  /**
   * The organization a project belongs to, or undefined for an orphan project.
   * Derived here rather than taken from the client, so a caller cannot ask
   * about another tenant's pull requests by naming its id.
   */
  findOrganizationForProject(projectId: string): Promise<string | undefined>;
  /**
   * The organization's projects split by what one caller may do with each.
   * Enumerated from the organization rather than the request, so a caller
   * cannot count a project by naming one it may not read.
   */
  resolveCallerProjectScope(input: {
    caller: CodingAgentScopeCaller;
    organizationId: string;
  }): Promise<CodingAgentCallerScope>;
}

type CodingAgentDependencies = {
  projects: typeof ProjectApi;
  github: typeof GithubApi;
  traces: typeof TraceApi;
  metrics: typeof MetricApi;
  retention: typeof DataRetentionApi;
  authz: typeof AuthzApi;
  organizations: typeof OrganizationApi;
  users: typeof UserApi;
  auditLog: typeof AuditLogApi;
  governance: typeof GovernanceRestApi;
};
type CodingAgentSetup = FeatureSetup<
  CodingAgentDependencies,
  CodingAgentServerConfig,
  CodingAgentRepositories
>;

export class CodingAgentModule implements CodingAgentApi {
  static readonly contract = CodingAgentApiToken;
  /** The shared fold-cache TTL the session fold cache keeps. */
  static readonly config = codingAgentConfig;
  static readonly secrets = {
    /** Keys the repo in a stored session's fact: CREDENTIALS_SECRET, else NEXTAUTH_SECRET. */
    repositoryKey: credentialsSecret,
    repositoryKeyFallback: sessionSecret,
  } as const;
  static readonly dependencies: CodingAgentDependencies = {
    projects: ProjectApi,
    github: GithubApi,
    /** Claude-call classification the session fold prices cache writes by; Sessions lens pages. */
    traces: TraceApi,
    /** What a session's cumulative metrics added inside a picked period. */
    metrics: MetricApi,
    /** Owns the platform default retention a session's rows are stamped with, read lazily. */
    retention: DataRetentionApi,
    /** Decides both project cuts of a cross-project read in one batched ask. */
    authz: AuthzApi,
    /** Names each personal workspace by its owner. */
    organizations: OrganizationApi,
    users: UserApi,
    /** Where a read that names people is written down. */
    auditLog: AuditLogApi,
    /** Decides which coding-assistant sources a bundled plan covers. */
    governance: GovernanceRestApi,
  };

  static async create({
    dependencies,
    repositories,
    secrets,
  }: CodingAgentSetup): Promise<CodingAgentModule> {
    const repositoryKeySecret =
      (await secrets.into(CodingAgentModule.secrets.repositoryKey, (value) => value ?? "")) ||
      (await secrets.into(CodingAgentModule.secrets.repositoryKeyFallback, (value) => value ?? ""));
    // One price list for the fold, its per-call rows and the reads that ask what it covers.
    const modelProviders = ModelCatalogCostEstimatorService.create();
    const service = CodingAgentFeatureService.create({
      sessions: repositories.sessions,
      traceSessions: repositories.traceSessions,
      metricSeries: repositories.metricSeries,
      cumulativeMetrics: dependencies.metrics,
      sessionEvents: repositories.sessionEvents,
      storedTraces: dependencies.traces,
      github: dependencies.github,
      projects: dependencies.projects,
      billing: GovernanceCodingAgentBillingService.create({ governance: dependencies.governance }),
      clock: SystemCodingAgentClockService.create(),
      modelProviders,
    });
    const scopeService = CodingAgentCallerScopeService.create({
      directory: CodingAgentScopeDirectoryService.create({
        projects: dependencies.projects,
        organizations: dependencies.organizations,
        users: dependencies.users,
      }),
      permissions: CodingAgentScopePermissionsService.create({ authz: dependencies.authz }),
    });
    const scope: CodingAgentScopeReads = {
      findOrganizationForProject: async (projectId: string) => {
        try {
          return await dependencies.projects.getOrganizationId(projectId);
        } catch {
          return undefined;
        }
      },
      resolveCallerProjectScope: (input) => scopeService.resolve(input),
    };
    const commands = CodingAgentCommandDispatcherService.create();
    const retention = {
      resolve: (tenantId: string) =>
        dependencies.retention.getResolvedForProject({ projectId: tenantId }),
    };
    const milestones = CodingAgentProjectMilestonesService.create();
    const processing = EventingCodingAgentProcessingAdapter.create({
      erasedTraces: dependencies.traces,
      traceCanonicalisation: dependencies.traces,
      modelProviders,
      costMetrics: OtelCodingAgentCostMetricsService.create(),
      projections: CodingAgentProjectionPersistenceService.create(repositories),
      projects: dependencies.projects,
      clock: SystemCodingAgentClockService.create(),
      defaultRetentionDays: () => dependencies.retention.getPlatformDefaultRetentionDays(),
      retention,
      sessionFacts: CodingAgentSessionFactsService.create({
        projects: dependencies.projects,
        sessions: repositories.sessions,
        recorder: milestones,
        clock: SystemCodingAgentClockService.create(),
      }),
      repositoryKeyOf: repositoryKeyOfWith({
        secret: repositoryKeySecret,
        normalizeHost: (host) => dependencies.github.normalizeRepositoryHost(host),
      }),
      sessionContextMemo: repositories.sessionContextMemo,
      sessionFoldCache: repositories.sessionFoldCache,
      github: dependencies.github,
      installationBackfill: service,
      receivedFacts: CodingAgentReceivedFactsService.create({
        traces: dependencies.traces,
        commands,
      }),
    }).build();
    return new CodingAgentModule({
      codingAgents: service,
      github: dependencies.github,
      traces: dependencies.traces,
      scope,
      visibility: CodingAgentViewerVisibilityService.create({ traces: dependencies.traces }),
      sessionGroups: CodingAgentSessionGroupsReadService.create({
        traces: dependencies.traces,
        sessions: service,
        findOrganizationForProject: (projectId) => scope.findOrganizationForProject(projectId),
      }),
      auditLog: dependencies.auditLog,
      processing,
      commands,
      milestones,
      retention,
      traceErasure: CodingAgentTraceErasureService.create({
        rows: repositories.traceSessions,
        retention,
      }),
    });
  }

  readonly #codingAgents: CodingAgentSessionService;
  readonly #github: GithubApi;
  readonly #traces: TraceApi;
  readonly #scope: CodingAgentScopeReads;
  readonly #visibility: CodingAgentViewerVisibilityReader;
  readonly #sessionGroups: CodingAgentSessionGroupsReadService;
  readonly #auditLog: Pick<AuditLogApi, "record">;
  readonly #processing: CodingAgentProcessingPipeline;
  readonly #commands: CodingAgentCommandDispatcherService;
  readonly #milestones: CodingAgentProjectMilestonesService;
  readonly #retention: RetentionPolicyResolver;
  readonly #traceErasure: CodingAgentTraceErasureService;

  private constructor({
    codingAgents,
    github,
    traces,
    scope,
    visibility,
    sessionGroups,
    auditLog,
    processing,
    commands,
    milestones,
    retention,
    traceErasure,
  }: {
    codingAgents: CodingAgentSessionService;
    github: GithubApi;
    traces: TraceApi;
    scope: CodingAgentScopeReads;
    visibility: CodingAgentViewerVisibilityReader;
    sessionGroups: CodingAgentSessionGroupsReadService;
    auditLog: Pick<AuditLogApi, "record">;
    processing: CodingAgentProcessingPipeline;
    commands: CodingAgentCommandDispatcherService;
    milestones: CodingAgentProjectMilestonesService;
    retention: RetentionPolicyResolver;
    traceErasure: CodingAgentTraceErasureService;
  }) {
    this.#codingAgents = codingAgents;
    this.#github = github;
    this.#traces = traces;
    this.#scope = scope;
    this.#visibility = visibility;
    this.#sessionGroups = sessionGroups;
    this.#auditLog = auditLog;
    this.#processing = processing;
    this.#commands = commands;
    this.#milestones = milestones;
    this.#retention = retention;
    this.#traceErasure = traceErasure;
  }

  /** coding_agent_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline({
    eventStore,
  }: { eventStore?: OwnEventStore | undefined } = {}): CodingAgentTraceErasurePipeline {
    this.#traceErasure.bindErasureEvents(eventStore);
    return this.#traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<CodingAgentTraceErasurePipeline>): void {
    this.#traceErasure.connect(commands);
  }

  /** The session pipeline this module registers, built once by {@link create}, and its store. */
  eventingPipeline({
    eventStore,
  }: { eventStore?: OwnEventStore } = {}): CodingAgentProcessingPipeline {
    this.#traceErasure.bindSessionEvents(eventStore);
    return this.#processing;
  }

  /** Binds the registered pipeline's own senders. */
  connectCommands(commands: EventingCommands<CodingAgentProcessingPipeline>): void {
    this.#commands.connect(commands);
  }

  /** coding_agent_project_milestones: the same in every role; peers react from their side (§9). */
  projectMilestonesPipeline(): CodingAgentProjectMilestonesDefinition {
    return buildCodingAgentProjectMilestonesPipeline(this.#retention);
  }

  /** Binds the sender the session-facts service records through. */
  connectProjectMilestones(
    commands: EventingCommands<CodingAgentProjectMilestonesDefinition>,
  ): void {
    this.#milestones.connect(commands);
  }

  contributeSpanFacts(data: ContributeSpanFactsCommandData): Promise<void> {
    return this.#commands.contributeSpanFacts(data);
  }

  findBySessionId(input: CodingAgentSessionLookupInput): Promise<CodingAgentSession | null> {
    return this.#codingAgents.findBySessionId(input);
  }

  /** The session one trace belongs to; its name follows content visibility, as on the list. */
  async findSessionForTraceForViewer(
    input: { projectId: string; traceId: string; authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSession | null> {
    const [visibility, session] = await Promise.all([
      this.#visibility.readVisibility({
        userId: by.id,
        projectId: input.projectId,
        authorization: input.authorization,
      }),
      this.#codingAgents.findSessionForTrace({
        projectId: input.projectId,
        traceId: input.traceId,
      }),
    ]);

    if (session === null) return null;
    return gateSessionTitle({
      session,
      canReadCapturedContent: visibility.canReadCapturedContent,
    });
  }

  findLastTurnOfSession(input: {
    projectId: string;
    sessionId: string;
  }): Promise<CodingAgentSessionLastTurn | null> {
    return this.#codingAgents.findLastTurnOfSession(input);
  }

  /** Port of main's `traces.codingAgentTranscript`: trace redacts for the viewer, then builds. */
  async readTranscriptForViewer(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number | undefined;
    viewerUserId: string;
    authorization?: Authorization;
  }): Promise<CodingAgentTranscript> {
    return codingAgentTranscriptSchema.parse(await this.#traces.readCodingAgentTranscript(input));
  }

  /** Port of main's `traces.sessions`: trace reads the page for the viewer, this enriches it. */
  readSessionGroupsForViewer(
    input: TraceSessionGroupsInput & { viewerUserId: string; authorization: Authorization },
  ): Promise<TracesSessionsPage> {
    return this.#sessionGroups.readForViewer(input);
  }

  linkTraceSessionsToPullRequests(
    input: CodingAgentTracePullRequestInput,
  ): Promise<CodingAgentTracePullRequestLink[]> {
    return this.#codingAgents.linkTraceSessionsToPullRequests(input);
  }

  /** One session's event sequence, in time order, keyset-paginated. */
  getSessionEvents(input: CodingAgentSessionEventsInput): Promise<{
    events: CodingAgentSessionEvent[];
    nextCursor: CodingAgentSessionCursor | null;
  }> {
    return this.#codingAgents.getSessionEvents(input);
  }

  /** The REST door's events page: both window bounds or neither, and an opaque cursor both ways. */
  async readSessionEventsPage(
    input: CodingAgentSessionEventsPageInput,
  ): Promise<CodingAgentSessionEventsPage> {
    // Half a window would silently widen the read past what the caller asked for.
    if ((input.from === undefined) !== (input.to === undefined)) {
      throw new ValidationError("from and to must be supplied together");
    }
    const { events, nextCursor } = await this.getSessionEvents({
      projectId: input.projectId,
      sessionId: input.sessionId,
      kinds: input.kinds,
      occurredAt:
        input.from !== undefined && input.to !== undefined
          ? { fromMs: input.from, toMs: input.to }
          : undefined,
      cursor: input.cursor !== undefined ? decodableCursor(input.cursor) : undefined,
      limit: input.limit,
    });
    return { events, nextCursor: nextCursor ? encodeSessionCursor(nextCursor) : null };
  }

  /** The project's "at a glance" totals over a window. */
  getUsageTotals(input: CodingAgentUsageTotalsInput): Promise<CodingAgentUsageTotals> {
    return this.#codingAgents.getUsageTotals(input);
  }

  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<CodingAgentUsageCount> {
    return this.#codingAgents.countUsage(input);
  }

  findDailySessionCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<CodingAgentDailySessionCount[]> {
    return this.#codingAgents.findDailySessionCounts(input);
  }

  /** The project's recent sessions in a window, newest first. */
  listRecent(input: CodingAgentRecentSessionsInput): Promise<CodingAgentSession[]> {
    return this.#codingAgents.listRecent(input);
  }

  /**
   * The Sessions screen's rows for one project, cut to what this viewer may
   * see: the title is the one conversation-derived value on the row, so it
   * follows content visibility, and the cost follows `cost:view`.
   */
  async listForProject(
    input: CodingAgentSessionsListInput & { authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSessionListRow[]> {
    const visibility = await this.#visibility.readVisibility({
      userId: by.id,
      projectId: input.projectId,
      authorization: input.authorization,
    });
    const rows = await this.#codingAgents.listForProject(input);

    return gateSessionListCost({
      rows: gateSessionListTitles({
        rows,
        canReadCapturedContent: visibility.canReadCapturedContent,
      }),
      canSeeCosts: visibility.canSeeCosts,
    });
  }

  /**
   * Records who read an answer that names people. Awaited by its callers before
   * the answer leaves, so a read is never served unrecorded.
   */
  async recordPullRequestUsageRead(read: CodingAgentPullRequestUsageRead): Promise<void> {
    await this.#auditLog.record({
      userId: read.readerUserId,
      organizationId: read.organizationId,
      action: "codingAgents.pullRequestUsage",
      targetKind: "pullRequest",
      targetId: `${read.repositoryHost}/${read.repositoryFullName}#${read.prNumber}`,
      args: {
        repository: read.repositoryFullName,
        host: read.repositoryHost,
        pullRequest: read.prNumber,
        contributingProjectCount: read.contributingProjectCount,
      },
    });
  }

  /** The GitHub web origin this instance is bound to. */
  githubWebBase(): string {
    return this.#github.getWebBase();
  }

  /** The organization a project belongs to, or undefined for an orphan. */
  findOrganizationForProject(projectId: string): Promise<string | undefined> {
    return this.#scope.findOrganizationForProject(projectId);
  }

  /** Reads pull-request usage across the caller's permitted projects. */
  async getPullRequestUsage(
    pullRequest: CodingAgentPullRequestRef,
    by: CodingAgentScopeCaller,
  ): Promise<{ usage: CodingAgentPullRequestUsage; organizationId: string }> {
    const organizationId = await this.requireOrganizationFor(pullRequest);
    const scope = await this.#scope.resolveCallerProjectScope({
      caller: by,
      organizationId,
    });
    const usage = await this.#codingAgents.getPullRequestUsage({
      organizationId,
      repositoryHost: pullRequest.repositoryHost,
      repositoryFullName: pullRequest.repositoryFullName,
      prNumber: pullRequest.prNumber,
      ...scope,
    });
    return { usage, organizationId };
  }

  /** Reads pull-request usage when the organization is already known. */
  async getOrganizationPullRequestUsage(
    pullRequest: {
      organizationId: string;
      repositoryHost: string;
      repositoryFullName: string;
      prNumber: number;
    },
    by: CodingAgentScopeCaller,
  ): Promise<CodingAgentPullRequestUsage> {
    const scope = await this.#scope.resolveCallerProjectScope({
      caller: by,
      organizationId: pullRequest.organizationId,
    });
    return this.#codingAgents.getPullRequestUsage({
      organizationId: pullRequest.organizationId,
      repositoryHost: pullRequest.repositoryHost,
      repositoryFullName: pullRequest.repositoryFullName,
      prNumber: pullRequest.prNumber,
      ...scope,
    });
  }

  /**
   * One pull request in full: totals, contributors, models and sessions. Each
   * session's title resolves against the project it ran in, since a reader
   * trusted with one project's conversations may not be trusted with another's.
   */
  async getPullRequestDetail(
    pullRequest: CodingAgentPullRequestRef,
    by: CodingAgentCaller,
  ): Promise<CodingAgentPullRequestDetail> {
    const organizationId = await this.requireOrganizationFor(pullRequest);
    const scope = await this.#scope.resolveCallerProjectScope({
      caller: { kind: "user", userId: by.id, impersonatorId: by.impersonatorId ?? null },
      organizationId,
    });
    const detail = await this.#codingAgents.getPullRequestDetail({
      organizationId,
      repositoryHost: pullRequest.repositoryHost,
      repositoryFullName: pullRequest.repositoryFullName,
      prNumber: pullRequest.prNumber,
      ...scope,
    });

    return {
      ...detail,
      sessions: gatePullRequestSessionTitles({
        sessions: detail.sessions,
        contentProjectIds: await this.contentProjectIdsFor({
          userId: by.id,
          projectIds: detail.sessions.map((session) => session.projectId),
        }),
      }),
    };
  }

  /** Reads personal pull-request usage and GitHub connection state. */
  async getPersonalProjectPullRequestUsage(
    input: { projectId: string },
    by: CodingAgentCaller,
  ): Promise<CodingAgentPersonalPullRequestUsage & { connection: CodingAgentGithubConnection }> {
    const organizationId = await this.#scope.findOrganizationForProject(input.projectId);
    const scope = organizationId
      ? await this.#scope.resolveCallerProjectScope({
          caller: { kind: "user", userId: by.id, impersonatorId: by.impersonatorId ?? null },
          organizationId,
        })
      : emptyCallerScope();

    const usage = await this.#codingAgents.getForPersonalProject({
      projectId: input.projectId,
      ...scope,
    });
    return { ...usage, connection: await this.githubConnection(organizationId) };
  }

  /**
   * Whether GitHub is connected for an organization, and the install URL when
   * it is not — null unless this instance actually has a GitHub App to install,
   * so the page never offers a link that leads nowhere.
   */
  async githubConnection(organizationId: string | undefined): Promise<CodingAgentGithubConnection> {
    if (!organizationId) return { connected: false, installUrl: null };

    const installations = await this.#github.getAllForOrganization(organizationId);
    const installable = Boolean(this.#github.getAppConfig().appSlug);
    return {
      connected: installations.length > 0,
      installUrl: installable
        ? `/api/github/install?organizationId=${encodeURIComponent(organizationId)}`
        : null,
    };
  }

  /**
   * Which of these projects the reader may read the captured content of, once
   * per distinct project and only for those that contributed a session. One
   * whose visibility cannot be resolved is absent, which hides its titles.
   */
  private async contentProjectIdsFor({
    userId,
    projectIds,
  }: {
    userId: string;
    projectIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    const distinct = [...new Set(projectIds)];
    const visible = await Promise.all(
      distinct.map(async (projectId) => {
        try {
          const visibility = await this.#visibility.readVisibility({ userId, projectId });
          return visibility.canReadCapturedContent ? projectId : null;
        } catch {
          return null;
        }
      }),
    );

    return new Set(visible.filter((projectId) => projectId !== null));
  }

  /** Resolves a pull-request project's organization or preserves the old error. */
  private async requireOrganizationFor(pullRequest: CodingAgentPullRequestRef): Promise<string> {
    const organizationId = await this.#scope.findOrganizationForProject(pullRequest.projectId);
    if (organizationId) return organizationId;
    throw new GithubPullRequestNotMappedError({
      repositoryFullName: pullRequest.repositoryFullName,
      prNumber: pullRequest.prNumber,
    });
  }
}

/** The cursor a caller sent back; one this door never wrote is a validation error. */
function decodableCursor(raw: string): CodingAgentSessionCursor {
  const read = readSessionCursor(raw);
  if (!read.decodable) throw new ValidationError("cursor is not decodable");
  return read.cursor;
}

/** Nothing readable, nothing priceable, nobody named. */
function emptyCallerScope(): CodingAgentCallerScope {
  return { permittedProjectIds: [], costProjectIds: [], projects: {} };
}
