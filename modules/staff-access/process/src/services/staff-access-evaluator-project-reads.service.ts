/**
 * evaluators.platform_usage and evaluators.projects_by_type (ADR-202): runs per evaluator type,
 * and one page of the projects that ran a type beside their owners' facts.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { AuthApi } from "@langwatch/auth-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS,
  type EvaluationApi,
  type EvaluatorProjectUsage,
} from "@langwatch/evaluation-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { TraceApi, TraceIngestionCount } from "@langwatch/trace-contract";

import {
  isoOfMs,
  otherKeyOf,
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
  rangeOf,
} from "../rules/staff-access-function.rules.ts";
import {
  evaluatorKindsOf,
  type MonitorKindFacts,
} from "../rules/staff-access-platform-function.rules.ts";

type EvaluatorProjectReadsDeps = Readonly<{
  projects: Pick<ProjectApi, "listNamesByIds">;
  organizations: Pick<OrganizationApi, "getAllMembers">;
  monitors: Pick<MonitorApi, "list">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  auth: Pick<AuthApi, "findSessionUsersSince">;
  traces: Pick<TraceApi, "countIngestionByProject">;
  evaluations: Pick<EvaluationApi, "countEvaluatorRunsByProject" | "countEvaluatorUsageByType">;
}>;

/** One organization's facts beside a project that ran an evaluator type. */
type OrganizationFacts = Readonly<{
  plan: string;
  paid: boolean;
  members: number;
  membersActive: number;
}>;

type ProjectMonitor = MonitorKindFacts & Readonly<{ enabled: boolean; ofType: boolean }>;

/** Who runs one evaluator type, each project through the module that owns its facts (§3). */
export class StaffAccessEvaluatorProjectReadsService {
  private constructor(private readonly deps: EvaluatorProjectReadsDeps) {}

  static create(deps: EvaluatorProjectReadsDeps): StaffAccessEvaluatorProjectReadsService {
    return new StaffAccessEvaluatorProjectReadsService(deps);
  }

  /** Runs per evaluator type over every tenant, the most used first. */
  async platformUsage({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"evaluators.platform_usage">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"evaluators.platform_usage">> {
    const range = rangeOf({
      since: input.since,
      ...(input.until ? { until: input.until } : {}),
      at,
    });
    const usage = await this.deps.evaluations.countEvaluatorUsageByType({
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    });
    const keyed = usage.map((type) => ({
      key: evaluatorUsageKeyOf(type.evaluatorType),
      row: {
        evaluatorType: evaluatorTypeOf(type.evaluatorType),
        projects: type.projects,
        runs: type.runs,
        errors: type.errors,
        skipped: type.skipped,
        errorsByCode: Object.fromEntries(type.errorsByCode.map(({ code, count }) => [code, count])),
      },
    }));
    const page = pageOf({
      rows: keyed,
      keyOf: (entry) => entry.key,
      name: "evaluators.platform_usage",
      ...pageInputOf(input),
    });
    return { ...page, items: page.items.map((entry) => entry.row) };
  }

  /** One page of the projects that ran the type; only the page's projects are read further. */
  async projectsByType({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"evaluators.projects_by_type">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"evaluators.projects_by_type">> {
    const range = rangeOf({
      since: input.since,
      ...(input.until ? { until: input.until } : {}),
      at,
    });
    const window = {
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    };
    const usage = await this.deps.evaluations.countEvaluatorRunsByProject({
      evaluatorType: input.evaluatorType,
      ...window,
    });
    // Past evaluation's cap the count and the last page are incomplete, so the answer says so.
    const paged = pageOf({
      rows: usage.projects,
      keyOf: (row) => row.projectId,
      name: "evaluators.projects_by_type",
      ...pageInputOf(input),
    });
    const page = { ...paged, truncated: paged.truncated || usage.truncated };
    if (page.items.length === 0) return { ...page, items: [] };
    const projectIds = page.items.map((row) => row.projectId);
    const identities = await this.deps.projects.listNamesByIds({ projectIds });
    const projects = new Map(identities.map((project) => [project.id, project]));
    const [traces, organizations, monitors] = await Promise.all([
      this.tracesOf({ projects: identities, ...window }),
      this.organizationFactsOf({
        organizationIds: [...new Set(identities.map((project) => project.organizationId))],
        since: window.since,
      }),
      this.monitorsOf({ projectIds: [...projects.keys()], evaluatorType: input.evaluatorType }),
    ]);
    const items = page.items.map((row) =>
      projectRowOf({
        row,
        project: projects.get(row.projectId),
        organizations,
        monitors: monitors.get(row.projectId) ?? [],
        traces: traces.get(row.projectId),
      }),
    );
    return { ...page, items };
  }

  /** Each project's traces, one read per organization: a read never spans two of them. */
  private async tracesOf({
    projects,
    since,
    until,
  }: {
    projects: readonly { id: string; organizationId: string }[];
    since: number;
    until: number;
  }): Promise<Map<string, TraceIngestionCount>> {
    const counts = new Map<string, TraceIngestionCount>();
    const byOrganization = new Map<string, string[]>();
    for (const { id, organizationId } of projects) {
      byOrganization.set(organizationId, [...(byOrganization.get(organizationId) ?? []), id]);
    }
    await pMapLimited({
      items: [...byOrganization.values()],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectIds) => {
        const read = await this.deps.traces.countIngestionByProject({ projectIds, since, until });
        for (const count of read) counts.set(count.projectId, count);
      },
    });
    return counts;
  }

  /** Each organization's plan, members and members with a session since `since`. */
  private async organizationFactsOf({
    organizationIds,
    since,
  }: {
    organizationIds: string[];
    since: number;
  }): Promise<Map<string, OrganizationFacts>> {
    const facts = new Map<string, OrganizationFacts>();
    await pMapLimited({
      items: organizationIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (organizationId) => {
        const [plan, members] = await Promise.all([
          this.deps.entitlements.getActivePlan({ organizationId }),
          this.deps.organizations.getAllMembers({ organizationId }),
        ]);
        const userIds = members.map((member) => member.id);
        const active =
          userIds.length === 0
            ? []
            : await this.deps.auth.findSessionUsersSince({ userIds, since });
        facts.set(organizationId, {
          plan: plan.type,
          paid: !plan.free,
          members: userIds.length,
          membersActive: active.length,
        });
      },
    });
    return facts;
  }

  /** Each project's monitors: one since moved to another type still explains its past runs. */
  private async monitorsOf({
    projectIds,
    evaluatorType,
  }: {
    projectIds: string[];
    evaluatorType: string;
  }): Promise<Map<string, ProjectMonitor[]>> {
    const byProject = new Map<string, ProjectMonitor[]>();
    await pMapLimited({
      items: projectIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const monitors = await this.deps.monitors.list({ projectId });
        byProject.set(
          projectId,
          monitors.map((monitor) => ({
            id: monitor.id,
            experimentId: monitor.experimentId ?? null,
            executionMode: monitor.executionMode,
            enabled: monitor.enabled,
            ofType: monitor.checkType === evaluatorType,
          })),
        );
      },
    });
    return byProject;
  }
}

/** One project's row: its run counts beside what its owners say about it, null where gone. */
function projectRowOf({
  row,
  project,
  organizations,
  monitors,
  traces,
}: {
  row: EvaluatorProjectUsage;
  project: { organizationId: string } | undefined;
  organizations: ReadonlyMap<string, OrganizationFacts>;
  monitors: readonly ProjectMonitor[];
  traces: { traces: number; lastTraceAt: number | null } | undefined;
}): StaffAccessFunctionOutput<"evaluators.projects_by_type">["items"][number] {
  const ofType = monitors.filter((monitor) => monitor.ofType);
  const organization = project ? organizations.get(project.organizationId) : undefined;
  return {
    organizationId: project?.organizationId ?? null,
    projectId: row.projectId,
    kinds: evaluatorKindsOf({ evaluators: row.evaluators, monitors }),
    kindsComplete: row.evaluators.length < EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS,
    monitors: ofType.length,
    enabledMonitors: ofType.filter((monitor) => monitor.enabled).length,
    runs: row.runs,
    errors: row.errors,
    lastRunAt: isoOfMs(row.lastRunAt),
    plan: organization?.plan ?? null,
    paid: organization?.paid ?? null,
    traces: traces?.traces ?? 0,
    lastTraceAt:
      traces?.lastTraceAt === null || traces?.lastTraceAt === undefined
        ? null
        : isoOfMs(traces.lastTraceAt),
    members: organization?.members ?? null,
    membersActiveSince: organization?.membersActive ?? null,
  };
}

const EVALUATOR_TYPE = /^[a-z0-9_.-]+(\/[a-z0-9_.-]+)*$/i;

/** A stored evaluator type as a plain path of words, else "other"; never a free name. */
function evaluatorTypeOf(value: string): string {
  return value.length <= 100 && EVALUATOR_TYPE.test(value) ? value : "other";
}

/** A page key per stored type: the type itself, or for each "other" one a digest of it. */
function evaluatorUsageKeyOf(value: string): string {
  const type = evaluatorTypeOf(value);
  if (type !== "other") return type;
  return otherKeyOf(value);
}
