import { AuthUnavailableError, type AuthApi } from "@langwatch/auth-contract";
import type { CodingAgentApi } from "@langwatch/coding-agent-contract";
import type { ConnectDeploymentView } from "@langwatch/enterprise-licensing-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import {
  USAGE_REPORT_SCHEMA_VERSION,
  USAGE_REPORT_SWITCHES_ON,
  type UsageReportSwitches,
} from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type {
  StoredObjectApi,
  StoredObjectStorageDestination,
} from "@langwatch/stored-object-contract";
import type { Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import { iso, rung, whereCounted, windowed } from "../rules/usage-report-figures.rules.ts";
import type { OpsHealthService } from "./ops-health.service.ts";
import { UsageReportCountService } from "./usage-report-count.service.ts";
import {
  type UsageReportScope,
  type UsageReportStoredPeers,
  UsageReportStoredService,
} from "./usage-report-stored.service.ts";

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
export interface UsageReportPeers extends UsageReportStoredPeers {
  readonly organizations: Pick<OrganizationApi, "countUsage" | "getAllMembers">;
  readonly projects: Pick<ProjectApi, "listIdsByOrganization" | "countUsage">;
  readonly users: Pick<UserApi, "countUsage" | "countUsageForMembers">;
  readonly auth: Pick<AuthApi, "countUsage" | "countUsageForMembers" | "resolveAuthProvider">;
  readonly evaluations: Pick<EvaluationApi, "countUsage">;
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

/** One report, and the counts that failed and are therefore not in it. */
export interface CollectedUsageReport {
  readonly payload: Record<string, unknown>;
  readonly missingCounts: readonly string[];
}

/**
 * The report one install sends, built from the dictionary (ADR-156, section
 * 10). Every figure comes from the module that owns it. Switching the optional
 * category off leaves the release and the size of the install, and nothing more.
 */
export class UsageReportCollectionService {
  private readonly stored: UsageReportStoredService;

  private constructor(private readonly deps: UsageReportCollectionServiceDependencies) {
    this.stored = UsageReportStoredService.create(deps.peers);
  }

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
  }: UsageReportCollectInput): Promise<CollectedUsageReport> {
    if (organizationIds.length === 0) {
      throw new Error("an install with no organization has nothing to report");
    }
    const counts = UsageReportCountService.create({ at: now.epochMilliseconds });
    const scope = await this.scopeOf({ organizationIds, counts });
    const [operational, optional] = await Promise.all([
      this.operational({ scope, connected }),
      switches.optional ? this.optional({ scope, switches, now }) : Promise.resolve({}),
    ]);
    const deployment = this.deps.deployment();

    const payload = {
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
    return { payload, missingCounts: counts.getLostCounts() };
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
    const counts = UsageReportCountService.create({ at: now.epochMilliseconds });
    const [scope, [members]] = await Promise.all([
      this.scopeOf({ organizationIds: [organizationId], counts }),
      counts.find({
        count: "members",
        read: () => peers.organizations.getAllMembers({ organizationId }),
      }),
    ]);
    const memberUserIds = members?.map((member) => member.id);
    const { organizationIds } = scope;
    const [organizations, stored, ingested, providers, signedIn, domains] = await Promise.all([
      counts.find({
        count: "organizations",
        read: () => peers.organizations.countUsage({ organizationIds }),
      }),
      scope.projectIds.length > 0 ? this.stored.collect(scope) : Promise.resolve({}),
      this.ingested(scope),
      counts.find({
        count: "model_providers",
        read: () => peers.modelProviders.countUsage({ organizationIds }),
      }),
      memberUserIds
        ? counts.find({
            count: "active_users",
            read: () =>
              peers.auth.countUsageForMembers({ memberUserIds, at: now.epochMilliseconds }),
          })
        : Promise.resolve([]),
      memberUserIds
        ? counts.find({
            count: "user_email_domains",
            read: () => peers.users.countUsageForMembers({ memberUserIds }),
          })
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
    counts,
  }: Pick<UsageReportScope, "organizationIds" | "counts">): Promise<UsageReportScope> {
    const projectIds = (
      await Promise.all(
        organizationIds.map((organizationId) =>
          this.deps.peers.projects.listIdsByOrganization({ organizationId }),
        ),
      )
    ).flat();
    return { organizationIds, projectIds, counts };
  }

  private async operational({
    scope,
    connected,
  }: {
    scope: UsageReportScope;
    connected: boolean;
  }): Promise<Record<string, unknown>> {
    const { organizationIds, counts } = scope;
    const [organizations, authMethods] = await Promise.all([
      counts.find({
        count: "organizations",
        read: () => this.deps.peers.organizations.countUsage({ organizationIds }),
      }),
      counts.find({ count: "auth_method", read: () => this.findAuthMethods() }),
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
    scope: UsageReportScope;
    switches: UsageReportSwitches;
    now: Instant;
  }): Promise<Record<string, unknown>> {
    const { peers, opsHealth: opsHealthReader } = this.deps;
    const { organizationIds, counts } = scope;
    const [stored, signedIn, domains, providers, ingested, mail, storageBackends, opsHealth] =
      await Promise.all([
        scope.projectIds.length > 0 ? this.stored.collect(scope) : Promise.resolve({}),
        // An unexpired session is a recent sign-in; one person on four devices is one.
        scope.projectIds.length > 0
          ? counts.find({
              count: "active_users",
              read: () => peers.auth.countUsage({ at: now.epochMilliseconds }),
            })
          : Promise.resolve([]),
        counts.find({ count: "user_email_domains", read: () => peers.users.countUsage() }),
        counts.find({
          count: "model_providers",
          read: () => peers.modelProviders.countUsage({ organizationIds }),
        }),
        this.ingested(scope),
        counts.find({ count: "email_configured", read: () => peers.mail.getMailDelivery() }),
        counts.find({ count: "storage_backend", read: () => this.findStorageBackends(scope) }),
        opsHealthReader
          ? counts.find({ count: "ops_health", read: () => opsHealthReader.read() })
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
  private async findStorageBackends({ projectIds }: UsageReportScope): Promise<string[]> {
    const [projectId] = projectIds;
    if (projectId === undefined) return [];
    const destination = await this.deps.peers.storage.getStorageDestination({ projectId });
    return [STORAGE_BACKEND[destination.kind]];
  }

  /** What ClickHouse holds: each figure lifetime and in both windows, each rung its first day. */
  private async ingested(scope: UsageReportScope): Promise<Record<string, unknown>> {
    const { peers } = this.deps;
    const { projectIds, counts } = scope;
    // One owner and one window at a time, as main reads them: each owner already asks
    // per project, so asking all fifteen at once overflows the ClickHouse queue.
    const byProject = <T>(
      count: string,
      read: (input: { projectIds: readonly string[]; since?: number }) => Promise<T>,
    ) => counts.findWindowsInClickHouse({ count, read: (since) => read({ projectIds, ...since }) });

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
    const onlineEvaluations = await counts.findInClickHouse({
      count: "evaluations_7d",
      read: () => peers.evaluations.countUsage({ projectIds, since: counts.sevenDays }),
    });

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
