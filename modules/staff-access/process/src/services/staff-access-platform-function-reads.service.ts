import type { AuthApi } from "@langwatch/auth-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import {
  type DataPrivacyApi,
  PII_REDACTION_MODEL_ANSWERED_OUTCOMES,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi, ResolvedRetention } from "@langwatch/data-retention-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import type { LogApi } from "@langwatch/log-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OpsApi, OpsServingProcess, OpsUpgradeStep } from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  STAFF_ACCESS_PLATFORM_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  pageOf,
  PROJECT_READS_IN_FLIGHT,
  rangeOf,
  isoOfMs,
  pageInputOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import {
  foldFallbacks,
  imageTagOf,
  countsByPlainWord,
  plainWordOf,
  releaseOf,
  upgradeErrorCodeOf,
  utcMonthsUntil,
} from "../rules/staff-access-platform-function.rules.ts";
import { isoText } from "../rules/staff-access.rules.ts";
import { StaffAccessBugReportReadsService } from "./staff-access-bug-report-reads.service.ts";
import { StaffAccessDropRuleReadsService } from "./staff-access-drop-rule-reads.service.ts";
import { StaffAccessEvaluatorProjectReadsService } from "./staff-access-evaluator-project-reads.service.ts";
import { StaffAccessJudgePromptReadsService } from "./staff-access-judge-prompt-reads.service.ts";
import type { StaffAccessLeaseService } from "./staff-access-lease.service.ts";
import { StaffAccessModelShutdownMailService } from "./staff-access-model-shutdown-mail.service.ts";
import type { StaffAccessModelShutdownProjectsService } from "./staff-access-model-shutdown-projects.service.ts";
import type { StaffAccessModelShutdownReadsService } from "./staff-access-model-shutdown-reads.service.ts";
import { StaffAccessOnlineEvaluationReadsService } from "./staff-access-online-evaluation-reads.service.ts";
import { StaffAccessPiiUsageReadsService } from "./staff-access-pii-usage-reads.service.ts";
import { StaffAccessUpgradeReadsService } from "./staff-access-upgrade-reads.service.ts";

type PlatformReadsDeps = Readonly<{
  ops: Pick<
    OpsApi,
    | "getUpgradeStatus"
    | "findServingProcesses"
    | "listUpgradeSteps"
    | "getUpgradeStep"
    | "listUpgradeTenants"
    | "listSystemMigrations"
    | "summarizeBugReportScreening"
    | "findModelShutdownOrganizations"
    | "findModelShutdownMailRecipients"
  >;
  langy: Pick<LangyApi, "getMirrorSettings">;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">;
  organizations: Pick<
    OrganizationApi,
    | "findBannedEmailDomains"
    | "findPlusAddressDomains"
    | "getAllMembers"
    | "findProvisioningSummary"
    | "listAllIds"
  >;
  monitors: Pick<MonitorApi, "list" | "findPromptConditions">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  auth: Pick<AuthApi, "findSessionUsersSince">;
  dataRetention: Pick<DataRetentionApi, "getResolvedForProject" | "getRetroactiveMutationProgress">;
  traces: Pick<
    TraceApi,
    "countIngestionByProject" | "countStoredSpanContent" | "findTraceStartTimes"
  >;
  logs: Pick<LogApi, "countStoredLogContent">;
  metrics: Pick<MetricApi, "countStoredMetricContent">;
  evaluations: Pick<
    EvaluationApi,
    "countEvaluatorUsageByType" | "countEvaluatorRunsByProject" | "countEvaluatorVersionCoverage"
  >;
  evaluators: Pick<EvaluatorApi, "findPromptConditions">;
  automations: Pick<AutomationApi, "getTriggerSentRetention" | "findEvaluationAlertFires">;
  dataPrivacy: Pick<
    DataPrivacyApi,
    | "countPiiRedactionOutcomes"
    | "findOrganizationsDroppingContent"
    | "findPiiRedactionUsage"
    | "findProjectContentDrops"
  >;
  gateway: Pick<GatewayApi, "findPiiRedactionSpendDays">;
  billing: Pick<BillingApi, "getCreditPayer">;
  modelShutdowns: Pick<StaffAccessModelShutdownReadsService, "shutdownUsage">;
  modelShutdownProjects: Pick<StaffAccessModelShutdownProjectsService, "shutdownProjects">;
  /** `signups.recent` answers with the lease's own guard (ADR-219, decision 9). */
  lease: Pick<StaffAccessLeaseService, "recentSignups">;
}>;

/** Tenant rows one step failure read walks at most, 200 a page. */
const MAX_TENANT_PAGES = 50;
const TENANT_PAGE_SIZE = 200;
const TENANT_IDS_PER_STEP = 20;
const RETENTION_MONTHS = 12;

/** The platform ops functions' reads, each through the owning module's `*Api` (§3). */
export class StaffAccessPlatformFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_PLATFORM_FUNCTIONS>;

  private constructor(
    private readonly deps: PlatformReadsDeps,
    private readonly evaluatorProjects: StaffAccessEvaluatorProjectReadsService,
    private readonly bugReportReads: StaffAccessBugReportReadsService,
  ) {
    const piiUsageReads = StaffAccessPiiUsageReadsService.create(deps);
    const dropRuleReads = StaffAccessDropRuleReadsService.create(deps);
    const onlineEvaluationReads = StaffAccessOnlineEvaluationReadsService.create(deps);
    const upgradeReads = StaffAccessUpgradeReadsService.create(deps);
    const judgePromptReads = StaffAccessJudgePromptReadsService.create(deps);
    const shutdownMail = StaffAccessModelShutdownMailService.create(deps);
    this.reads = {
      "releases.state": (call) => this.releasesState(call),
      "upgrade.step_failures": (call) => this.stepFailures(call),
      "upgrade.steps": (call) => upgradeReads.steps(call),
      "org.retention": (call) => this.retention(call),
      "evaluators.platform_usage": (call) => this.evaluatorProjects.platformUsage(call),
      "evaluators.version_coverage": (call) => onlineEvaluationReads.versionCoverage(call),
      "evaluators.prompt_conditions": (call) => judgePromptReads.promptConditions(call),
      "automation.trigger_sent_retention": () => onlineEvaluationReads.triggerSentRetention(),
      "automation.alert_fire_lag": (call) => onlineEvaluationReads.alertFireLag(call),
      "evaluators.projects_by_type": (call) => this.evaluatorProjects.projectsByType(call),
      "models.shutdown_usage": (call) => this.deps.modelShutdowns.shutdownUsage(call),
      "models.shutdown_projects": (call) => this.deps.modelShutdownProjects.shutdownProjects(call),
      "models.shutdown_mail_recipients": (call) => shutdownMail.recipients(call),
      "pii.redaction_fallbacks": (call) => this.piiFallbacks(call),
      "pii.usage_by_org": (call) => piiUsageReads.usageByOrg(call),
      "privacy.drop_rules_with_logs": (call) => dropRuleReads.dropRulesWithLogs(call),
      "platform.bug_reports": (call) => this.bugReportReads.bugReports(call),
      "signup.banned_domains": (call) => this.bannedDomains(call),
      "signup.plus_address_domains": (call) => this.plusAddressDomains(call),
      "signups.recent": (call) => this.deps.lease.recentSignups(call),
    };
  }

  static create(deps: PlatformReadsDeps): StaffAccessPlatformFunctionReadsService {
    return new StaffAccessPlatformFunctionReadsService(
      deps,
      StaffAccessEvaluatorProjectReadsService.create(deps),
      StaffAccessBugReportReadsService.create(deps),
    );
  }

  private async releasesState({
    input,
  }: {
    input: StaffAccessFunctionInput<"releases.state">;
  }): Promise<StaffAccessFunctionOutput<"releases.state">> {
    const [status, processes, steps] = await Promise.all([
      this.deps.ops.getUpgradeStatus(),
      this.deps.ops.findServingProcesses(),
      this.deps.ops.listUpgradeSteps({}),
    ]);
    const mirror = this.deps.langy.getMirrorSettings();
    const version = status.version;
    const imageRelease = version.kind === "release" ? version.release : version.containsRelease;
    return {
      installedRelease: status.installed === null ? null : releaseOf(status.installed),
      imageRelease: imageRelease === null ? null : releaseOf(imageRelease),
      imageCommit:
        version.kind === "development" && version.commit ? commitOf(version.commit) : null,
      upgradeState: plainWordOf(status.state),
      stepsByStatus: countsByPlainWord(status.counts),
      unfinishedSteps: pageOf({
        rows: unfinishedStepsOf(steps.items),
        keyOf: (row) => row.stepId,
        name: "releases.state.unfinishedSteps",
      }),
      failedTargets: status.failedTargets,
      lastRunOutcome: status.lastRun?.outcome ? plainWordOf(status.lastRun.outcome) : null,
      lastRunFinishedAt: status.lastRun?.finishedAt ? isoTextOf(status.lastRun.finishedAt) : null,
      services: pageOf({
        rows: servicesOf(processes),
        keyOf: (row) => `${row.role}/${row.release ?? ""}/${row.imageTag}`,
        name: "releases.state.services",
        ...pageInputOf(input),
      }),
      settings: pageOf({
        rows: [
          {
            key: "langy.mirror_project_id",
            set: mirror.projectId !== null,
            value: mirror.projectId,
          },
        ],
        keyOf: (row) => row.key,
        name: "releases.state.settings",
      }),
    };
  }

  private async stepFailures({
    input,
  }: {
    input: StaffAccessFunctionInput<"upgrade.step_failures">;
  }): Promise<StaffAccessFunctionOutput<"upgrade.step_failures">> {
    const [failedSteps, parked] = await Promise.all([
      this.deps.ops.listUpgradeSteps({ status: "failed" }),
      this.parkedTenants({ stepId: input.stepId }),
    ]);
    const steps = new Map<string, OpsUpgradeStep | null>(
      failedSteps.items.map((step) => [step.id, step]),
    );
    for (const stepId of parked.byStep.keys()) if (!steps.has(stepId)) steps.set(stepId, null);
    const rows = [...steps.entries()]
      .filter(([stepId]) => input.stepId === undefined || stepId === input.stepId)
      .map(([stepId, step]) => {
        const tenants = parked.byStep.get(stepId) ?? [];
        const lastTenantAt = Math.max(0, ...tenants.map((tenant) => tenant.updatedAt));
        const stamp = step?.finishedAt ?? step?.updatedAt;
        const lastStepAt = stamp ? Temporal.Instant.from(stamp).epochMilliseconds : 0;
        const lastAttemptAt = Math.max(lastTenantAt, lastStepAt);
        return {
          stepId,
          mode: step ? plainWordOf(step.mode) : "tenant",
          state: step ? plainWordOf(step.status) : "parked",
          attempt: step?.attempt ?? 0,
          errorCode: step?.lastError?.trim() ? upgradeErrorCodeOf(step.lastError) : null,
          failedTenants: tenants.length,
          tenantIds: tenants.slice(0, TENANT_IDS_PER_STEP).map((tenant) => tenant.tenantId),
          lastAttemptAt: lastAttemptAt > 0 ? isoOfMs(lastAttemptAt) : null,
          tenantScanComplete: parked.complete,
        };
      });
    return pageOf({
      rows,
      keyOf: (row) => row.stepId,
      name: "upgrade.step_failures",
      ...pageInputOf(input),
    });
  }

  /** Parked tenant rows by step, newest first, over at most 10,000 rows; incomplete past that. */
  private async parkedTenants({ stepId }: { stepId: string | undefined }): Promise<{
    byStep: Map<string, { tenantId: string; updatedAt: number }[]>;
    complete: boolean;
  }> {
    const byStep = new Map<string, { tenantId: string; updatedAt: number }[]>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_TENANT_PAGES; page += 1) {
      const answer = await this.deps.ops.listUpgradeTenants({
        state: "parked",
        limit: TENANT_PAGE_SIZE,
        ...(stepId === undefined ? {} : { step: stepId }),
        ...(cursor === null ? {} : { cursor }),
      });
      for (const row of answer.items) {
        const rows = byStep.get(row.migrationName) ?? [];
        rows.push({ tenantId: row.tenantId, updatedAt: row.updatedAt.getTime() });
        byStep.set(row.migrationName, rows);
      }
      cursor = answer.cursor;
      if (cursor === null) break;
    }
    return { byStep, complete: cursor === null };
  }

  private async retention({
    input,
    organizationId,
    at,
  }: {
    input: StaffAccessFunctionInput<"org.retention">;
    organizationId: string;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"org.retention">> {
    const page = pageOf({
      rows: await this.deps.projects.listIdsByOrganization({ organizationId }),
      keyOf: (projectId) => projectId,
      name: "org.retention",
      ...pageInputOf(input),
    });
    const projectIds = page.items;
    const months = utcMonthsUntil({ at, count: RETENTION_MONTHS });
    const monthly = await Promise.all(
      months.map(async (month) => ({
        key: month.key,
        counts: await this.deps.traces.countIngestionByProject({
          projectIds,
          since: month.since,
          until: month.until,
        }),
      })),
    );
    const facts = await this.retentionFactsOf({ projectIds });
    const items = projectIds.flatMap((projectId) => {
      const fact = facts.get(projectId);
      if (fact === undefined) return [];
      const tracesByMonth = Object.fromEntries(
        monthly.map(({ key, counts }) => [
          key,
          counts.find((count) => count.projectId === projectId)?.traces ?? 0,
        ]),
      );
      const oldest = Object.entries(tracesByMonth).find(([, traces]) => traces > 0);
      return [
        {
          projectId,
          tracesRetentionDays: fact.resolved.traces,
          scenariosRetentionDays: fact.resolved.scenarios,
          experimentsRetentionDays: fact.resolved.experiments,
          tracesByMonth,
          oldestMonthWithTraces: oldest ? oldest[0] : null,
          pendingRetentionRewrites: fact.pendingRewrites,
        },
      ];
    });
    return { ...page, items };
  }

  /** Each project's retention days and unfinished rewrites, a few projects at a time. */
  private async retentionFactsOf({ projectIds }: { projectIds: readonly string[] }) {
    const facts = new Map<string, { resolved: ResolvedRetention; pendingRewrites: number }>();
    await pMapLimited({
      items: [...projectIds],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const [resolved, rewrites] = await Promise.all([
          this.deps.dataRetention.getResolvedForProject({ projectId }),
          this.deps.dataRetention.getRetroactiveMutationProgress({ projectId }),
        ]);
        facts.set(projectId, {
          resolved,
          pendingRewrites: rewrites.filter((rewrite) => !rewrite.isDone).length,
        });
      },
    });
    return facts;
  }

  /** Tallied outcomes over the range as fallbacks per day, reason and organization. */
  private async piiFallbacks({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"pii.redaction_fallbacks">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"pii.redaction_fallbacks">> {
    const range = rangeOf({
      since: input.since,
      ...(input.until ? { until: input.until } : {}),
      at,
    });
    const tallies = await this.deps.dataPrivacy.countPiiRedactionOutcomes({
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    });
    const fold = foldFallbacks({ tallies, answered: PII_REDACTION_MODEL_ANSWERED_OUTCOMES });
    return {
      fallbacks: fold.fallbacks,
      modelBatches: fold.modelBatches,
      organizationsAffected: fold.organizationsAffected,
      days: pageOf({
        rows: fold.days.map((row) => ({ ...row, day: isoOfMs(row.day) })),
        keyOf: (row) => row.day,
        name: "pii.redaction_fallbacks.days",
      }),
      organizations: pageOf({
        rows: fold.organizations,
        keyOf: (row) => row.organizationId,
        name: "pii.redaction_fallbacks.organizations",
        ...pageInputOf(input),
      }),
    };
  }

  private async bannedDomains({
    input,
  }: {
    input: StaffAccessFunctionInput<"signup.banned_domains">;
  }): Promise<StaffAccessFunctionOutput<"signup.banned_domains">> {
    const banned = await this.deps.organizations.findBannedEmailDomains();
    return pageOf({
      rows: banned.map((row) => ({
        domain: row.domain,
        reason: row.reason,
        bannedByUserId: row.bannedBy.userId,
        via: row.via,
        bannedAt: isoOfMs(row.createdAt),
      })),
      keyOf: (row) => row.domain,
      name: "signup.banned_domains",
      ...pageInputOf(input),
    });
  }

  /** The allowlist with who allowed each domain and how, as user ids, never emails (ADR-221). */
  private async plusAddressDomains({
    input,
  }: {
    input: StaffAccessFunctionInput<"signup.plus_address_domains">;
  }): Promise<StaffAccessFunctionOutput<"signup.plus_address_domains">> {
    const { domains } = await this.deps.organizations.findPlusAddressDomains();
    return pageOf({
      rows: domains.map((row) => ({
        domain: row.domain,
        reason: row.reason,
        allowedByUserId: row.allowedBy?.userId ?? null,
        via: row.via,
        allowedAt: isoOfMs(row.createdAt),
      })),
      keyOf: (row) => row.domain,
      name: "signup.plus_address_domains",
      ...pageInputOf(input),
    });
  }
}

const COMMIT = /^[0-9a-f]{7,40}$/i;

function commitOf(value: string): string {
  return COMMIT.test(value) ? value : "other";
}

const FINISHED_STEP_STATUSES: ReadonlySet<string> = new Set(["done", "not-needed"]);

/** The steps still to finish, without their reports, log lines or error text. */
function unfinishedStepsOf(steps: readonly OpsUpgradeStep[]) {
  return steps
    .filter((step) => !FINISHED_STEP_STATUSES.has(step.status))
    .map((step) => ({
      stepId: step.id,
      mode: plainWordOf(step.mode),
      state: plainWordOf(step.status),
      attempt: step.attempt,
      waitingOnProcesses: step.waitingOn.length,
      startedAt: step.startedAt ? isoTextOf(step.startedAt) : null,
      updatedAt: step.updatedAt ? isoTextOf(step.updatedAt) : null,
    }));
}

/** One row per role, release and image tag: how many processes, since when, last seen. */
function servicesOf(processes: readonly OpsServingProcess[]) {
  const byService = new Map<
    string,
    {
      role: string;
      release: string | null;
      imageTag: string;
      processes: number;
      startedAt: number;
      seenAt: number;
    }
  >();
  for (const serving of processes) {
    const role = plainWordOf(serving.role);
    const release = serving.release === null ? null : releaseOf(serving.release);
    const imageTag = imageTagOf(serving.image);
    const key = `${role}/${release ?? ""}/${imageTag}`;
    const row = byService.get(key) ?? {
      role,
      release,
      imageTag,
      processes: 0,
      startedAt: serving.startedAt,
      seenAt: serving.lastSeenAt,
    };
    row.processes += 1;
    row.startedAt = Math.min(row.startedAt, serving.startedAt);
    row.seenAt = Math.max(row.seenAt, serving.lastSeenAt);
    byService.set(key, row);
  }
  return [...byService.values()].map(({ startedAt, seenAt, ...row }) => ({
    ...row,
    since: isoOfMs(startedAt),
    lastSeenAt: isoOfMs(seenAt),
  }));
}

function isoTextOf(text: string): string {
  return isoText(Temporal.Instant.from(text));
}
