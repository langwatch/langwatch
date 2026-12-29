/**
 * models.shutdown_projects (ADR-202): each active project with something that runs by itself on a
 * model its provider shut down or is about to, every fact from the module that owns it.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import {
  type EvaluatorApi,
  type EvaluatorModelUse,
  runsModelAtLabel,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { GatewayApi, GatewayAttachedGuardrail } from "@langwatch/gateway-contract";
import {
  type ModelProviderApi,
  modelsShutDownWithin,
  SHUTDOWN_NOTICE_DAYS,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  DAY_MS,
  isoOfMs,
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
} from "../rules/staff-access-function.rules.ts";

type ModelShutdownProjectsDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findModelUses" | "findPinnedWorkflowVersionIds">;
  monitors: Pick<MonitorApi, "findEnabledOnModels" | "list">;
  gateway: Pick<GatewayApi, "findAttachedGuardrails">;
  workflows: Pick<WorkflowApi, "countByModel">;
  modelProviders: Pick<ModelProviderApi, "countDefaultsByModel" | "findResolvedDefault">;
  topics: Pick<TopicApi, "findDefaultEvaluations" | "getClusteringStatus">;
  projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  traces: Pick<TraceApi, "countIngestionByProject">;
  evaluations: Pick<EvaluationApi, "findLastEvaluations">;
}>;

const logger = createLogger("langwatch:staff-access:model-shutdown-projects");

const DEFAULT_ACTIVE_DAYS = 30;
/** Project ids one read of their organizations asks for. */
const PROJECT_IDS_PER_READ = 1000;
/** The models a topic clustering calls: one names the topics, one embeds the texts. */
const TOPIC_CLUSTERING_FEATURES = [
  "analytics.topic_clustering_llm",
  "analytics.topic_clustering_embeddings",
] as const;

const NOTHING_RUNS = {
  onlineEvaluations: 0,
  guardrailMonitors: 0,
  gatewayGuardrails: 0,
  publishedWorkflows: 0,
  topicClusterings: 0,
};
type Counts = typeof NOTHING_RUNS;
/** Something of one project that runs on one model, and how many of it. */
type Running = Readonly<{
  projectId: string;
  model: string;
  kind: keyof Counts;
  count: number;
}>;
type ProjectActivity = Readonly<{ lastTraceAt: number | null; lastEvaluationAt: number | null }>;
type Window = Readonly<{ since: number; until: number }>;

export class StaffAccessModelShutdownProjectsService {
  private constructor(private readonly deps: ModelShutdownProjectsDeps) {}

  static create(deps: ModelShutdownProjectsDeps): StaffAccessModelShutdownProjectsService {
    return new StaffAccessModelShutdownProjectsService(deps);
  }

  /** One page of the projects something runs in; only theirs is then read, per organization. */
  async shutdownProjects({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"models.shutdown_projects">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"models.shutdown_projects">> {
    const until = at.epochMilliseconds;
    const window = {
      since: until - (input.activeWithinDays ?? DEFAULT_ACTIVE_DAYS) * DAY_MS,
      until,
    };
    const shutdowns = modelsShutDownWithin({
      days: input.withinDays ?? SHUTDOWN_NOTICE_DAYS,
      today: at.toString().slice(0, 10),
    });
    const models = shutdowns.map(({ modelId }) => modelId);
    const [saved, onDefaults] = await Promise.all([
      this.savedRunsOn({ models }),
      this.projectIdsOnDefaults({ models }),
    ]);
    const organizationOf = await this.organizationsOf({
      projectIds: [...new Set([...saved.map(({ projectId }) => projectId), ...onDefaults])],
    });
    const page = pageOf({
      rows: [...organizationOf.keys()],
      keyOf: (projectId) => projectId,
      name: "models.shutdown_projects",
      ...pageInputOf(input),
    });
    const projectIds = page.items;
    const topicClusterings = await this.topicClusteringsOn({
      projectIds: projectIds.filter((projectId) => onDefaults.has(projectId)),
      models,
      window,
    });
    const running = [...saved, ...topicClusterings];
    const rows = projectIds.flatMap((projectId) => {
      const organizationId = organizationOf.get(projectId);
      if (organizationId === undefined) return [];
      const inProject = running.filter((run) => run.projectId === projectId);
      return shutdowns.flatMap(({ modelId: model, date: shutdownDate, isShutDown }) => {
        const runs = inProject.filter((run) => run.model === model);
        if (runs.length === 0) return [];
        return [{ organizationId, projectId, model, shutdownDate, isShutDown, ...countsOf(runs) }];
      });
    });
    const { activity, plans, organizationsUnread } = await this.factsOf({ rows, window });
    const items = rows.flatMap((row) => {
      const active = activity.get(row.projectId);
      const plan = plans.get(row.organizationId);
      if (!active || !plan) return [];
      return [
        {
          ...row,
          ...plan,
          lastTraceAt: active.lastTraceAt === null ? null : isoOfMs(active.lastTraceAt),
          lastEvaluationAt:
            active.lastEvaluationAt === null ? null : isoOfMs(active.lastEvaluationAt),
        },
      ];
    });
    return { organizationsUnread, projects: { ...page, items, total: items.length } };
  }

  /** The evaluations, guardrails and workflows that run by themselves on the models. */
  private async savedRunsOn({ models }: { models: readonly string[] }): Promise<Running[]> {
    const [uses, workflows] = await Promise.all([
      this.deps.evaluators.findModelUses({ models }),
      this.deps.evaluators
        .findPinnedWorkflowVersionIds()
        .then((pinnedVersionIds) =>
          this.deps.workflows.countByModel({ models, pinnedVersionIds, publishedOnly: true }),
        ),
    ]);
    const judges = await this.judgesOn({ models, uses });
    return [
      ...judges,
      ...workflows.map(({ projectId, model, workflows: count }) => ({
        projectId,
        model,
        kind: "publishedWorkflows" as const,
        count,
      })),
    ];
  }

  /** Online evaluations and guardrails, each at the evaluator version its label runs. */
  private async judgesOn({
    models,
    uses,
  }: {
    models: readonly string[];
    uses: readonly EvaluatorModelUse[];
  }): Promise<Running[]> {
    const usedIds = uses.map(({ evaluatorId }) => evaluatorId);
    const monitors = await this.deps.monitors.findEnabledOnModels({
      models,
      evaluatorIds: [...new Set(usedIds)],
    });
    const attached = await this.attachedGuardrails({
      evaluatorIds: [
        ...usedIds,
        ...monitors.flatMap(({ isGuardrail, evaluatorId }) =>
          isGuardrail && evaluatorId ? [evaluatorId] : [],
        ),
      ],
    });
    const guardrails = attached.filter(({ usesMonitor }) => usesMonitor);
    const guardrailMonitors = await this.guardrailMonitorsOf({ models, guardrails });
    const modelsAt = modelsAtLabelOf(uses);
    const modelsOf = (monitor: MonitorModelRun) =>
      monitor.isOnOwnSettings ? monitor.ownModels : modelsAt(monitor);
    return [
      ...monitors.flatMap((monitor) =>
        modelsOf(monitor).map((model) => ({
          projectId: monitor.projectId,
          model,
          kind: monitor.isGuardrail
            ? ("guardrailMonitors" as const)
            : ("onlineEvaluations" as const),
          count: 1,
        })),
      ),
      ...guardrails.flatMap((guardrail) => {
        const { projectId, evaluatorId } = guardrail;
        const monitor = guardrailMonitors.find(
          (candidate) => candidate.projectId === projectId && candidate.evaluatorId === evaluatorId,
        );
        return (monitor ? modelsOf(monitor) : []).map((model) => ({
          projectId,
          model,
          kind: "gatewayGuardrails" as const,
          count: 1,
        }));
      }),
      // The gateway runs a language model only on the answer, never before the model call.
      ...attached
        .filter(({ usesMonitor, direction }) => !usesMonitor && direction !== "PRE")
        .flatMap((guardrail) =>
          modelsAt(guardrail).map((model) => ({
            projectId: guardrail.projectId,
            model,
            kind: "gatewayGuardrails" as const,
            count: 1,
          })),
        ),
    ];
  }

  /** The gateway guardrails on these evaluators that a working key attaches. */
  private async attachedGuardrails({
    evaluatorIds,
  }: {
    evaluatorIds: readonly string[];
  }): Promise<GatewayAttachedGuardrail[]> {
    if (evaluatorIds.length === 0) return [];
    return this.deps.gateway.findAttachedGuardrails({ evaluatorIds: [...new Set(evaluatorIds)] });
  }

  /** Every guardrail monitor of the evaluators, oldest first: the gateway runs the first one. */
  private async guardrailMonitorsOf({
    models,
    guardrails,
  }: {
    models: readonly string[];
    guardrails: readonly GatewayAttachedGuardrail[];
  }): Promise<MonitorModelRun[]> {
    if (guardrails.length === 0) return [];
    const evaluatorIds = [...new Set(guardrails.map(({ evaluatorId }) => evaluatorId))];
    const found = await this.deps.monitors.findEnabledOnModels({ models, evaluatorIds });
    return found.filter(({ isGuardrail }) => isGuardrail);
  }

  /**
   * The projects whose topic clustering may run on one of the models: it reads the project's
   * default models, so those of an organization that saved one of the models as a default.
   */
  private async projectIdsOnDefaults({
    models,
  }: {
    models: readonly string[];
  }): Promise<Set<string>> {
    const defaults = await this.deps.modelProviders.countDefaultsByModel({ models });
    const projectIds = new Set<string>();
    for (const organizationId of new Set(defaults.map((row) => row.organizationId))) {
      const live = await this.deps.projects.findLiveNonGovernanceIdsByOrganization({
        organizationId,
      });
      for (const projectId of live) projectIds.add(projectId);
    }
    return projectIds;
  }

  private async topicClusteringsOn({
    projectIds,
    models,
    window,
  }: {
    projectIds: string[];
    models: readonly string[];
    window: Window;
  }): Promise<Running[]> {
    const found: Running[] = [];
    await pMapLimited({
      items: projectIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const resolved = await Promise.all(
          TOPIC_CLUSTERING_FEATURES.map((featureKey) =>
            this.deps.modelProviders.findResolvedDefault({ projectId, featureKey }),
          ),
        );
        const used = new Set(resolved.flatMap((effective) => effective?.model ?? []));
        const onModels = models.filter((model) => used.has(model));
        if (onModels.length === 0) return;
        const count = await this.topicClusteringsOf({ projectId, window });
        if (count === 0) return;
        const kind = "topicClusterings" as const;
        found.push(...onModels.map((model) => ({ projectId, model, kind, count })));
      },
    });
    return found;
  }

  /** The topic clustering evaluations, and the daily clustering unless one of them replaced it. */
  private async topicClusteringsOf({
    projectId,
    window,
  }: {
    projectId: string;
    window: Window;
  }): Promise<number> {
    const [monitors, status, moved] = await Promise.all([
      this.deps.monitors.list({ projectId }),
      this.deps.topics.getClusteringStatus({ projectId }),
      this.deps.topics.findDefaultEvaluations({ projectId }),
    ]);
    const evaluations = monitors.filter(
      (monitor) =>
        monitor.enabled &&
        monitor.executionMode === "ON_MESSAGE" &&
        monitor.checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE,
    );
    const isMoved = evaluations.some(({ id }) => moved.some(({ monitorId }) => monitorId === id));
    const isDaily = !isMoved && status.lastRunAt !== null && status.lastRunAt >= window.since;
    return evaluations.length + (isDaily ? 1 : 0);
  }

  /** Each live project's organization; an archived or deleted project has none. */
  private async organizationsOf({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, string>> {
    const organizations = new Map<string, string>();
    for (let start = 0; start < projectIds.length; start += PROJECT_IDS_PER_READ) {
      const page = projectIds.slice(start, start + PROJECT_IDS_PER_READ);
      const live = await this.deps.projects.listNamesByIds({ projectIds: page, liveOnly: true });
      for (const project of live) organizations.set(project.id, project.organizationId);
    }
    return organizations;
  }

  /**
   * The page's active projects, one read per organization, and the plans of their owners. An
   * organization that cannot be read is named instead, so the rest of the page still answers.
   */
  private async factsOf({
    rows,
    window,
  }: {
    rows: readonly { projectId: string; organizationId: string }[];
    window: Window;
  }): Promise<{
    activity: Map<string, ProjectActivity>;
    plans: Map<string, { plan: string; paid: boolean }>;
    organizationsUnread: string[];
  }> {
    const organizationsUnread: string[] = [];
    const activity = new Map<string, ProjectActivity>();
    const plans = new Map<string, { plan: string; paid: boolean }>();
    await pMapLimited({
      items: [...new Set(rows.map(({ organizationId }) => organizationId))],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (organizationId) => {
        const owned = rows.filter((row) => row.organizationId === organizationId);
        const projectIds = [...new Set(owned.map(({ projectId }) => projectId))];
        try {
          const active = await this.activityOf({ projectIds, window });
          if (active.size === 0) return;
          const plan = await this.deps.entitlements.getActivePlan({ organizationId });
          for (const [projectId, times] of active) activity.set(projectId, times);
          plans.set(organizationId, { plan: plan.type, paid: !plan.free });
        } catch (error) {
          logger.warn(
            { error, organizationId },
            "Could not read an organization's activity or plan",
          );
          organizationsUnread.push(organizationId);
        }
      },
    });
    return { activity, plans, organizationsUnread: organizationsUnread.toSorted() };
  }

  /** The last trace and evaluation of one organization's projects, for those that had any. */
  private async activityOf({
    projectIds,
    window,
  }: {
    projectIds: string[];
    window: Window;
  }): Promise<Map<string, ProjectActivity>> {
    const reads = [
      this.deps.traces.countIngestionByProject({ projectIds, ...window }),
      this.deps.evaluations.findLastEvaluations({ projectIds, ...window }),
    ] as const;
    // A failed read waits for the other, so the organization keeps its slot until both end.
    await Promise.allSettled(reads);
    const [traces, evaluations] = await Promise.all(reads);
    const active = new Map<string, ProjectActivity>();
    for (const projectId of projectIds) {
      const lastTraceAt = traces.find((row) => row.projectId === projectId)?.lastTraceAt ?? null;
      const lastEvaluationAt =
        evaluations.find((row) => row.projectId === projectId)?.lastEvaluationAt ?? null;
      if (lastTraceAt === null && lastEvaluationAt === null) continue;
      active.set(projectId, { lastTraceAt, lastEvaluationAt });
    }
    return active;
  }
}

/** The models an evaluator runs at a label, from where it is saved on them. */
function modelsAtLabelOf(uses: readonly EvaluatorModelUse[]) {
  const byEvaluator = new Map<string, EvaluatorModelUse[]>();
  for (const use of uses) {
    byEvaluator.set(use.evaluatorId, [...(byEvaluator.get(use.evaluatorId) ?? []), use]);
  }
  return ({
    evaluatorId,
    evaluatorLabel: label,
  }: {
    evaluatorId: string | null;
    evaluatorLabel: string | null;
  }): string[] =>
    (byEvaluator.get(evaluatorId ?? "") ?? [])
      .filter((use) => runsModelAtLabel({ use, label }))
      .map(({ model }) => model);
}

function countsOf(running: readonly Running[]): Counts {
  const counts = { ...NOTHING_RUNS };
  for (const { kind, count } of running) counts[kind] += count;
  return counts;
}
