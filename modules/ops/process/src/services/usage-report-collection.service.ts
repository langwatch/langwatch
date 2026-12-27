import type { AnnotationApi } from "@langwatch/annotation-contract";
import { AuthUnavailableError, type AuthApi } from "@langwatch/auth-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { CodingAgentApi } from "@langwatch/coding-agent-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { ConnectDeploymentView } from "@langwatch/enterprise-licensing-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { GithubApi } from "@langwatch/github-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import {
  USAGE_REPORT_SCHEMA_VERSION,
  USAGE_REPORT_SWITCHES_ON,
  type UsageReportSwitches,
} from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type {
  StoredObjectApi,
  StoredObjectStorageDestination,
} from "@langwatch/stored-object-contract";
import type { Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  iso,
  rung,
  whereCounted,
  type Windowed,
  windowed,
} from "../rules/usage-report-figures.rules.ts";
import type { OpsHealthService } from "./ops-health.service.ts";

const logger = createLogger("langwatch:ops:usage-report-collection");

const DAY_MS = 24 * 60 * 60 * 1000;

/** The report's word for each destination, as the field has always named it. */
const STORAGE_BACKEND: Record<StoredObjectStorageDestination["kind"], string> = {
  s3: "s3",
  file: "local",
  azure: "azure",
};

/** What the deployment says about itself, supplied by the process. */
interface UsageReportDeployment {
  readonly version: string;
  readonly installMethod: string;
  readonly chartVersion: string | undefined;
  readonly environment: string;
  readonly hostname: string | undefined;
  /** Left out of the report until its owner answers it. */
  readonly gatewayConfigured?: boolean;
}

/** Every module that owns a figure, asked through its own `countUsage`. */
export interface UsageReportPeers {
  readonly organizations: Pick<OrganizationApi, "countUsage" | "getAllMembers">;
  readonly projects: Pick<ProjectApi, "listIdsByOrganization" | "countUsage">;
  readonly users: Pick<UserApi, "countUsage" | "countUsageForMembers">;
  readonly auth: Pick<AuthApi, "countUsage" | "countUsageForMembers" | "resolveAuthProvider">;
  readonly datasets: Pick<DatasetApi, "countUsage">;
  readonly annotations: Pick<AnnotationApi, "countUsage">;
  readonly monitors: Pick<MonitorApi, "countUsage">;
  readonly evaluations: Pick<EvaluationApi, "countUsage">;
  readonly experiments: Pick<ExperimentApi, "countUsage">;
  readonly prompts: Pick<PromptApi, "countUsage">;
  readonly workflows: Pick<WorkflowApi, "countUsage">;
  readonly automations: Pick<AutomationApi, "countUsage">;
  readonly github: Pick<GithubApi, "countUsage">;
  readonly langy: Pick<LangyApi, "countUsage">;
  readonly dashboards: Pick<DashboardApi, "countUsage">;
  readonly modelProviders: Pick<ModelProviderApi, "countUsage">;
  readonly traces: Pick<TraceApi, "countUsage">;
  readonly scenarios: Pick<ScenarioApi, "countUsage">;
  readonly gateway: Pick<GatewayApi, "countUsage">;
  readonly instantEvals: Pick<InstantEvalApi, "countUsage">;
  readonly codingAgents: Pick<CodingAgentApi, "countUsage">;
  readonly mail: Pick<NotificationApi, "getMailDelivery">;
  readonly storage: Pick<StoredObjectApi, "getStorageDestination">;
}

interface UsageReportCollectionServiceDependencies {
  readonly peers: UsageReportPeers;
  readonly deployment: () => UsageReportDeployment;
  /** Left out of the report until the process composes it, like `gatewayConfigured`. */
  readonly opsHealth?: Pick<OpsHealthService, "read">;
}

export interface UsageReportCollectInput {
  readonly organizationIds: readonly string[];
  readonly instanceId: string;
  readonly firstSeenAt: Instant | undefined;
  /** Whether any license on this install names a hosted service. */
  readonly connected: boolean;
  /** The key licenses verify against, and the license it verified. */
  readonly license: Pick<
    ConnectDeploymentView,
    "licenseKeySource" | "licenseKeyFingerprint" | "licenseId" | "licenseVerified"
  >;
  readonly switches?: UsageReportSwitches;
  readonly now: Instant;
}

interface Scope {
  readonly organizationIds: readonly string[];
  readonly projectIds: readonly string[];
  readonly sevenDays: number;
  readonly twentyEightDays: number;
}

/**
 * The report one install sends, built from the dictionary (ADR-156, section
 * 10). Every figure comes from the module that owns it. Switching the optional
 * category off leaves the release and the size of the install, and nothing more.
 */
export class UsageReportCollectionService {
  private constructor(private readonly deps: UsageReportCollectionServiceDependencies) {}

  static create(deps: UsageReportCollectionServiceDependencies): UsageReportCollectionService {
    return new UsageReportCollectionService(deps);
  }

  async collect({
    organizationIds,
    instanceId,
    firstSeenAt,
    connected,
    license,
    switches = USAGE_REPORT_SWITCHES_ON,
    now,
  }: UsageReportCollectInput): Promise<Record<string, unknown>> {
    if (organizationIds.length === 0) {
      throw new Error("an install with no organization has nothing to report");
    }
    const scope = await this.scopeOf({ organizationIds, now });
    const [operational, optional] = await Promise.all([
      this.operational({ scope, connected }),
      switches.optional ? this.optional({ scope, switches, now }) : Promise.resolve({}),
    ]);
    const deployment = this.deps.deployment();

    return {
      instance_id: instanceId,
      report_schema_version: USAGE_REPORT_SCHEMA_VERSION,
      version: deployment.version,
      install_method: deployment.installMethod,
      chart_version: deployment.chartVersion ?? null,
      environment: deployment.environment,
      first_seen_at: firstSeenAt ? iso(firstSeenAt.epochMilliseconds) : null,
      timestamp: iso(now.epochMilliseconds),
      ...operational,
      license_key_source: license.licenseKeySource,
      license_key_fingerprint: license.licenseKeyFingerprint,
      license_id: license.licenseId,
      license_verified: license.licenseVerified,
      ...optional,
    };
  }

  /**
   * One organization's own figures, for a caller who is not an install admin. What only
   * the whole install can answer (its identity, release, hostname, sign-in, mail and
   * storage) is left out rather than shown install-wide.
   */
  async collectForOrganization({
    organizationId,
    now,
  }: {
    organizationId: string;
    now: Instant;
  }): Promise<Record<string, unknown>> {
    const { peers } = this.deps;
    const [scope, [members]] = await Promise.all([
      this.scopeOf({ organizationIds: [organizationId], now }),
      findCount("members", () => peers.organizations.getAllMembers({ organizationId })),
    ]);
    const memberUserIds = members?.map((member) => member.id);
    const { organizationIds } = scope;
    const [organizations, stored, ingested, providers, signedIn, domains] = await Promise.all([
      findCount("organizations", () => peers.organizations.countUsage({ organizationIds })),
      scope.projectIds.length > 0 ? this.stored(scope) : Promise.resolve({}),
      this.ingested(scope),
      findCount("model_providers", () => peers.modelProviders.countUsage({ organizationIds })),
      memberUserIds
        ? findCount("active_users", () =>
            peers.auth.countUsageForMembers({ memberUserIds, at: now.epochMilliseconds }),
          )
        : Promise.resolve([]),
      memberUserIds
        ? findCount("user_email_domains", () => peers.users.countUsageForMembers({ memberUserIds }))
        : Promise.resolve([]),
    ]);

    return {
      report_schema_version: USAGE_REPORT_SCHEMA_VERSION,
      timestamp: iso(now.epochMilliseconds),
      organizations: organizationIds.length,
      projects: scope.projectIds.length,
      ...whereCounted(organizations, organizationFigures),
      ...stored,
      ...whereCounted(signedIn, (count) => ({ active_users_28d: count.signedInUsers })),
      ...ingested,
      ...whereCounted(domains, (count) => ({ user_email_domains: count.emailDomains })),
      ...whereCounted(providers, (count) => ({ model_providers: count.providers.toSorted() })),
    };
  }

  private async scopeOf({
    organizationIds,
    now,
  }: {
    organizationIds: readonly string[];
    now: Instant;
  }): Promise<Scope> {
    const projectIds = (
      await Promise.all(
        organizationIds.map((organizationId) =>
          this.deps.peers.projects.listIdsByOrganization({ organizationId }),
        ),
      )
    ).flat();
    return {
      organizationIds,
      projectIds,
      sevenDays: now.epochMilliseconds - 7 * DAY_MS,
      twentyEightDays: now.epochMilliseconds - 28 * DAY_MS,
    };
  }

  private async operational({
    scope,
    connected,
  }: {
    scope: Scope;
    connected: boolean;
  }): Promise<Record<string, unknown>> {
    const { organizationIds } = scope;
    const [organizations, authMethods] = await Promise.all([
      findCount("organizations", () =>
        this.deps.peers.organizations.countUsage({ organizationIds }),
      ),
      findCount("auth_method", () => this.findAuthMethods()),
    ]);
    return {
      organizations: organizationIds.length,
      projects: scope.projectIds.length,
      ...whereCounted(organizations, organizationFigures),
      ...whereCounted(authMethods.flat(), (method) => ({ auth_method: method })),
      connected,
    };
  }

  /**
   * An install with no project yet has nothing project-scoped to count, and
   * the tenancy guard refuses an empty project list: those figures are left
   * out, and the organization's own fields still go.
   */
  private async optional({
    scope,
    switches,
    now,
  }: {
    scope: Scope;
    switches: UsageReportSwitches;
    now: Instant;
  }): Promise<Record<string, unknown>> {
    const { peers, opsHealth: opsHealthReader } = this.deps;
    const { organizationIds } = scope;
    const [stored, signedIn, domains, providers, ingested, mail, storageBackends, opsHealth] =
      await Promise.all([
        scope.projectIds.length > 0 ? this.stored(scope) : Promise.resolve({}),
        // An unexpired session is a recent sign-in; one person on four devices is one.
        scope.projectIds.length > 0
          ? findCount("active_users", () => peers.auth.countUsage({ at: now.epochMilliseconds }))
          : Promise.resolve([]),
        findCount("user_email_domains", () => peers.users.countUsage()),
        findCount("model_providers", () => peers.modelProviders.countUsage({ organizationIds })),
        this.ingested(scope),
        findCount("email_configured", () => peers.mail.getMailDelivery()),
        findCount("storage_backend", () => this.findStorageBackends(scope)),
        opsHealthReader
          ? findCount("ops_health", () => opsHealthReader.read())
          : Promise.resolve([]),
      ]);
    const deployment = this.deps.deployment();

    return {
      ...stored,
      ...whereCounted(signedIn, (count) => ({ active_users_28d: count.signedInUsers })),
      ...ingested,
      ...whereCounted(domains, (count) => ({ user_email_domains: count.emailDomains })),
      ...(switches.hostname ? { hostname: deployment.hostname ?? null } : {}),
      // Names only: a key, an endpoint and a deployment name never travel.
      ...whereCounted(providers, (count) => ({ model_providers: count.providers.toSorted() })),
      ...whereCounted(storageBackends.flat(), (backend) => ({ storage_backend: backend })),
      ...whereCounted(mail, ({ provider }) => ({ email_configured: provider !== undefined })),
      ...(deployment.gatewayConfigured === undefined
        ? {}
        : { gateway_configured: deployment.gatewayConfigured }),
      ...whereCounted(opsHealth, (health) => ({ ops_health: health })),
    };
  }

  /** The sign-in the install offers; empty where this process composes no sign-in mode. */
  private async findAuthMethods(): Promise<string[]> {
    try {
      return [await this.deps.peers.auth.resolveAuthProvider()];
    } catch (error) {
      if (error instanceof AuthUnavailableError) return [];
      throw error;
    }
  }

  /** Where the install's first project writes its objects; empty before any project exists. */
  private async findStorageBackends({ projectIds }: Scope): Promise<string[]> {
    const [projectId] = projectIds;
    if (projectId === undefined) return [];
    const destination = await this.deps.peers.storage.getStorageDestination({ projectId });
    return [STORAGE_BACKEND[destination.kind]];
  }

  /** What the relational owners hold: windowed figures, lifetime totals and the ladder. */
  private async stored(scope: Scope) {
    const { peers } = this.deps;
    const { projectIds, organizationIds } = scope;
    const byProject = <T>(
      count: string,
      read: (input: { projectIds: readonly string[]; since?: number }) => Promise<T>,
    ) => inWindows({ scope, count, read: (since) => read({ projectIds, ...since }) });

    const [
      datasets,
      annotations,
      monitors,
      experiments,
      prompts,
      workflows,
      automations,
      langy,
      pullRequests,
      projects,
      recentProjects,
      organizations,
      dashboards,
      modelProviders,
    ] = await Promise.all([
      byProject("datasets", (input) => peers.datasets.countUsage(input)),
      byProject("annotations", (input) => peers.annotations.countUsage(input)),
      byProject("monitors", (input) => peers.monitors.countUsage(input)),
      byProject("experiments", (input) => peers.experiments.countUsage(input)),
      byProject("prompts", (input) => peers.prompts.countUsage(input)),
      byProject("workflows", (input) => peers.workflows.countUsage(input)),
      byProject("automations", (input) => peers.automations.countUsage(input)),
      byProject("langy", (input) => peers.langy.countUsage(input)),
      // Windowed on the day a pull request was opened, not the day it was noticed.
      inWindows({
        scope,
        count: "pull_requests",
        read: (since) => peers.github.countUsage({ organizationIds, ...since }),
      }),
      findCount("projects", () => peers.projects.countUsage({ organizationIds })),
      findCount("projects_28d", () =>
        peers.projects.countUsage({ organizationIds, since: scope.twentyEightDays }),
      ),
      findCount("organizations", () => peers.organizations.countUsage({ organizationIds })),
      findCount("dashboards", () => peers.dashboards.countUsage({ projectIds })),
      findCount("model_providers", () => peers.modelProviders.countUsage({ organizationIds })),
    ]);

    return {
      ...whereCounted(annotations.lifetime, (count) => ({
        annotationQueues: count.annotationQueues,
        annotationQueueItems: count.annotationQueueItems,
        annotationScores: count.annotationScores,
      })),
      ...whereCounted(dashboards, (count) => ({ customGraphs: count.builderCharts })),
      ...windowed("annotations", annotations, (count) => count.annotations),
      ...windowed("batch_evaluations", datasets, (count) => count.batchEvaluations),
      ...windowed("datasets", datasets, (count) => count.datasets),
      ...windowed("dataset_records", datasets, (count) => count.datasetRecords),
      ...windowed("experiments", experiments, (count) => count.experiments),
      ...windowed("prompts", prompts, (count) => count.prompts),
      ...windowed("monitors", monitors, (count) => count.monitors),
      ...windowed("workflows", workflows, (count) => count.workflows),
      ...windowed("triggers", automations, (count) => count.triggers),
      ...windowed("pull_requests", pullRequests, (count) => count.pullRequests),
      ...windowed("langy_turns", langy, (count) => count.turns),
      ...windowed("langy_active_users", langy, (count) => count.activeUsers),
      ...whereCounted(projects, (count) => rung("first_project_at", count.firstProjectAt)),
      ...whereCounted(organizations, (count) =>
        rung("first_member_at", count.secondMemberJoinedAt),
      ),
      ...whereCounted(datasets.lifetime, (count) => rung("first_dataset_at", count.firstDatasetAt)),
      ...whereCounted(datasets.lifetime, (count) =>
        rung("first_evaluation_at", count.firstBatchEvaluationAt),
      ),
      ...whereCounted(monitors.lifetime, (count) => rung("first_monitor_at", count.firstMonitorAt)),
      ...whereCounted(prompts.lifetime, (count) => rung("first_prompt_at", count.firstPromptAt)),
      ...whereCounted(workflows.lifetime, (count) =>
        rung("first_workflow_at", count.firstWorkflowAt),
      ),
      ...whereCounted(modelProviders, (count) =>
        rung("first_model_provider_at", count.firstModelProviderAt),
      ),
      ...whereCounted(annotations.lifetime, (count) =>
        rung("first_annotation_at", count.firstAnnotationAt),
      ),
      ...whereCounted(automations.lifetime, (count) =>
        rung("first_trigger_at", count.firstTriggerAt),
      ),
      ...whereCounted(experiments.lifetime, (count) =>
        rung("first_experiment_at", count.firstExperimentAt),
      ),
      ...whereCounted(langy.lifetime, (count) => rung("first_langy_turn_at", count.firstTurnAt)),
      ...whereCounted(recentProjects, (count) => ({
        active_projects_28d: count.updatedProjects,
      })),
    };
  }

  /** What ClickHouse holds: each figure lifetime and in both windows, each rung its first day. */
  private async ingested(scope: Scope): Promise<Record<string, unknown>> {
    const { peers } = this.deps;
    const { projectIds } = scope;
    // One owner and one window at a time, as main reads them: each owner already asks
    // per project, so asking all fifteen at once overflows the ClickHouse queue.
    const byProject = <T>(
      count: string,
      read: (input: { projectIds: readonly string[]; since?: number }) => Promise<T>,
    ) => inWindowsInTurn({ scope, count, read: (since) => read({ projectIds, ...since }) });

    const traces = await byProject("traces", (input) => peers.traces.countUsage(input));
    const scenarios = await byProject("scenarios", (input) => peers.scenarios.countUsage(input));
    const instantEvals = await byProject("instant_evals", (input) =>
      peers.instantEvals.countUsage(input),
    );
    const codingAgents = await byProject("coding_agents", (input) =>
      peers.codingAgents.countUsage(input),
    );
    const gateway = await byProject("gateway", (input) => peers.gateway.countUsage(input));
    // Judges failing now is what this figure is for, so it is asked over seven days alone.
    const onlineEvaluations = await findCount("evaluations_7d", () =>
      peers.evaluations.countUsage({ projectIds, since: scope.sevenDays }),
    );

    return {
      ...windowed("traces", traces, (count) => count.traces),
      ...windowed("scenario_runs", scenarios, (count) => count.runs),
      ...windowed("spans", traces, (count) => count.spans),
      ...windowed("instant_eval_runs", instantEvals, (count) => count.runs),
      ...windowed("instant_eval_judgments", instantEvals, (count) => count.judgments),
      // Instant-eval answers judged results only for organizations that keep their results.
      ...windowed("instant_eval_judged_results", instantEvals, (count) => count.judgedResults),
      ...whereCounted(onlineEvaluations, (count) => ({
        online_evaluation_runs_7d: count.runs,
        online_evaluation_errors_7d: count.errors,
        online_evaluations_skipped_7d: count.skipped,
        online_evaluations_by_engine_7d: count.byEngine,
      })),
      ...windowed("coding_agent_sessions", codingAgents, (count) => count.sessions),
      ...windowed("gateway_requests", gateway, (count) => count.requests),
      ...windowed("gateway_spend_usd", gateway, (count) => count.spendUsd),
      ...whereCounted(gateway.lifetime, (count) =>
        rung("first_gateway_request_at", count.firstRequestAt),
      ),
      ...whereCounted(instantEvals.lifetime, (count) =>
        rung("first_instant_eval_run_at", count.firstRunAt),
      ),
      ...whereCounted(codingAgents.lifetime, (count) =>
        rung("first_coding_agent_session_at", count.firstSessionAt),
      ),
    };
  }
}

function organizationFigures(
  count: Awaited<ReturnType<UsageReportPeers["organizations"]["countUsage"]>>,
) {
  return {
    teams: count.teams,
    users: count.members,
    // The first provider named: an install with two is still an install using SSO.
    sso_provider: count.ssoProviders[0] ?? null,
  };
}

/** The one answer, or none where the count failed: the report then goes without its figures. */
async function findCount<T>(count: string, read: () => Promise<T>): Promise<T[]> {
  try {
    return [await read()];
  } catch (error) {
    // The name only: a store's error text can quote the query and its values.
    const errorName = error instanceof Error ? error.name : typeof error;
    logger.warn({ count, errorName }, "a count failed and was left out of the usage report");
    return [];
  }
}

interface WindowedRead<T> {
  readonly scope: Scope;
  /** What the log calls the count, should a stretch of it fail. */
  readonly count: string;
  readonly read: (since: { since?: number }) => Promise<T>;
}

async function inWindows<T>({ scope, count, read }: WindowedRead<T>): Promise<Windowed<T>> {
  const [lifetime, sevenDays, twentyEightDays] = await Promise.all([
    findCount(count, () => read({})),
    findCount(`${count}_7d`, () => read({ since: scope.sevenDays })),
    findCount(`${count}_28d`, () => read({ since: scope.twentyEightDays })),
  ]);
  return { lifetime, sevenDays, twentyEightDays };
}

/** The same three stretches, each asked once the one before has answered. */
async function inWindowsInTurn<T>({ scope, count, read }: WindowedRead<T>): Promise<Windowed<T>> {
  const lifetime = await findCount(count, () => read({}));
  const sevenDays = await findCount(`${count}_7d`, () => read({ since: scope.sevenDays }));
  const twentyEightDays = await findCount(`${count}_28d`, () =>
    read({ since: scope.twentyEightDays }),
  );
  return { lifetime, sevenDays, twentyEightDays };
}
