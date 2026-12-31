/**
 * What uses a model that is about to shut down, each fact from the module that owns it: across
 * every project first, then per organization what ran lately and what calls the provider itself.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import {
  type EvaluatorApi,
  type EvaluatorModelUse,
  runsModelAtLabel,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import {
  isAtOwnAddress,
  isCustomModelOf,
  type ModelProviderApi,
  toSelectableProvider,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import type { PromptApi, PromptModelUse } from "@langwatch/prompt-contract";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  isPromptUsed,
  MODEL_USE_WINDOW_DAYS,
  type ModelUseKind,
  modelUsePath,
  shutdownModelOf,
} from "../rules/model-shutdown-mail.rules.ts";

export interface ModelShutdownUsePeers {
  readonly monitors: Pick<MonitorApi, "findEnabledOnModels" | "list">;
  readonly evaluators: Pick<
    EvaluatorApi,
    "findModelUses" | "findOnDefaultModel" | "findPinnedWorkflowVersionIds" | "getAll"
  >;
  readonly workflows: Pick<WorkflowApi, "findOnModels">;
  readonly prompts: Pick<PromptApi, "findOnModels">;
  readonly modelProviders: Pick<
    ModelProviderApi,
    "countDefaultsByModel" | "findResolvedDefault" | "getExecutionProviders"
  >;
  readonly topics: Pick<TopicApi, "findDefaultEvaluations" | "getClusteringStatus">;
  readonly evaluations: Pick<EvaluationApi, "countEvaluatorOutcomes">;
  readonly traces: Pick<TraceApi, "findUsedPromptIds">;
  readonly projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds">;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT_IDS_PER_READ = 1000;
const PROJECT_READS_IN_FLIGHT = 8;

/** One named thing that uses the model, and where a person opens it. */
export type NamedModelUse = Readonly<{
  kind: ModelUseKind;
  model: string;
  name: string;
  path: string;
}>;

/** What runs on a project's default model. */
export type DefaultModelUse = Readonly<{
  model: string;
  hasTopicClustering: boolean;
  evaluators: number;
}>;

export type ProjectModelUses = Readonly<{
  project: ProjectIdentity;
  named: readonly NamedModelUse[];
  defaults: readonly DefaultModelUse[];
}>;

/** Something saved on a model; `needsRun` when only a use in the window makes it count. */
type SavedUse = Readonly<{
  projectId: string;
  kind: ModelUseKind;
  model: string;
  id: string;
  name: string;
  hasQuery: boolean;
  needsRun: boolean;
}>;

/** What one organization has saved on the models, before its projects are read. */
export type ModelShutdownCandidate = Readonly<{
  organizationId: string;
  projects: readonly ProjectIdentity[];
  saved: readonly SavedUse[];
  prompts: readonly PromptModelUse[];
  hasDefaults: boolean;
}>;

type Window = Readonly<{ from: number; to: number }>;
type OutcomeIds = ReadonlyMap<string, ReadonlySet<string>>;

export class ModelShutdownUseService {
  static create(peers: ModelShutdownUsePeers): ModelShutdownUseService {
    return new ModelShutdownUseService(peers);
  }

  private constructor(private readonly peers: ModelShutdownUsePeers) {}

  /** The organizations with something saved on one of the models, archived projects left out. */
  async findCandidates({
    models,
  }: {
    models: readonly string[];
  }): Promise<ModelShutdownCandidate[]> {
    const evaluators = await this.peers.evaluators.findModelUses({ models });
    const [monitors, workflows, prompts, defaults] = await Promise.all([
      this.monitorsOn({ models, evaluators }),
      this.workflowsOn({ models }),
      this.peers.prompts.findOnModels({ models }),
      this.peers.modelProviders.countDefaultsByModel({ models }),
    ]);
    const saved = [...monitors, ...evaluatorsAsSaved(evaluators), ...workflows];
    const onDefaults = new Set(defaults.map(({ organizationId }) => organizationId));
    const defaultProjectIds = await Promise.all(
      [...onDefaults].map((organizationId) =>
        this.peers.projects.findLiveNonGovernanceIdsByOrganization({ organizationId }),
      ),
    );
    const projects = await this.liveProjects({
      projectIds: [
        ...[...saved, ...prompts].map(({ projectId }) => projectId),
        ...defaultProjectIds.flat(),
      ],
    });
    const organizationIds = [...new Set(projects.map(({ organizationId }) => organizationId))];
    return organizationIds.map((organizationId) => {
      const own = projects.filter((project) => project.organizationId === organizationId);
      const ids = new Set(own.map(({ id }) => id));
      return {
        organizationId,
        projects: own,
        saved: saved.filter(({ projectId }) => ids.has(projectId)),
        prompts: prompts.filter(({ projectId }) => ids.has(projectId)),
        hasDefaults: onDefaults.has(organizationId),
      };
    });
  }

  /** Per project, what still uses the models at their provider's own API. */
  async findUses({
    candidate,
    models,
    until,
  }: {
    candidate: ModelShutdownCandidate;
    models: readonly string[];
    /** The end of the window a use counts in, epoch milliseconds. */
    until: number;
  }): Promise<ProjectModelUses[]> {
    const { organizationId, projects } = candidate;
    const window = { from: until - MODEL_USE_WINDOW_DAYS * DAY_MS, to: until };
    const ran = await this.evaluatorsRunIn({
      projectIds: projects.map(({ id }) => id),
      window,
    });
    const sharedPromptIds = await this.sharedPromptIdsUsed({
      organizationId,
      prompts: candidate.prompts,
      window,
    });
    const found: ProjectModelUses[] = [];
    await pMapLimited({
      items: [...projects],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (project) => {
        const atVendor = await this.modelsAtVendor({ projectId: project.id, models });
        if (atVendor.length === 0) return;
        const read = { projectId: project.id, models: atVendor, ran, window };
        const [saved, prompts, defaults] = await Promise.all([
          this.savedUsesOf({ ...read, saved: candidate.saved }),
          this.promptUsesOf({ ...read, prompts: candidate.prompts, sharedPromptIds }),
          candidate.hasDefaults ? this.defaultUsesOf(read) : [],
        ]);
        const named = [...saved, ...prompts].toSorted((a, b) => a.name.localeCompare(b.name));
        if (named.length + defaults.length > 0) found.push({ project, named, defaults });
      },
    });
    return found.toSorted((a, b) => a.project.name.localeCompare(b.project.name));
  }

  /** Online evaluations and guardrails, each at the evaluator version its label runs. */
  private async monitorsOn({
    models,
    evaluators,
  }: {
    models: readonly string[];
    evaluators: readonly EvaluatorModelUse[];
  }): Promise<SavedUse[]> {
    const byEvaluator = new Map<string, EvaluatorModelUse[]>();
    for (const use of evaluators) {
      byEvaluator.set(use.evaluatorId, [...(byEvaluator.get(use.evaluatorId) ?? []), use]);
    }
    const monitors = await this.peers.monitors.findEnabledOnModels({
      models,
      evaluatorIds: [...byEvaluator.keys()],
    });
    const modelsOf = ({
      isOnOwnSettings,
      ownModels,
      evaluatorId,
      evaluatorLabel,
    }: MonitorModelRun) =>
      isOnOwnSettings
        ? ownModels
        : (byEvaluator.get(evaluatorId ?? "") ?? [])
            .filter((use) => runsModelAtLabel({ use, label: evaluatorLabel }))
            .map(({ model }) => model);
    return monitors.flatMap((monitor) =>
      modelsOf(monitor).map((model) => ({
        projectId: monitor.projectId,
        kind: "onlineEvaluations" as const,
        model,
        id: monitor.monitorId,
        name: monitor.name,
        hasQuery: monitor.hasQuery,
        // A guardrail runs only when a call asks for it.
        needsRun: monitor.isGuardrail,
      })),
    );
  }

  private async workflowsOn({ models }: { models: readonly string[] }): Promise<SavedUse[]> {
    const pinnedVersionIds = await this.peers.evaluators.findPinnedWorkflowVersionIds();
    const found = await this.peers.workflows.findOnModels({
      models,
      pinnedVersionIds,
      publishedOnly: true,
    });
    return found.map(({ projectId, model, workflowId, name }) => ({
      projectId,
      kind: "workflows",
      model,
      id: workflowId,
      name,
      hasQuery: false,
      needsRun: false,
    }));
  }

  private async liveProjects({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<ProjectIdentity[]> {
    const ids = [...new Set(projectIds)];
    const live: ProjectIdentity[] = [];
    for (let start = 0; start < ids.length; start += PROJECT_IDS_PER_READ) {
      const page = ids.slice(start, start + PROJECT_IDS_PER_READ);
      live.push(
        ...(await this.peers.projects.listNamesByIds({ projectIds: page, liveOnly: true })),
      );
    }
    return live;
  }

  /** The evaluators and monitors that ran in the window, by project. */
  private async evaluatorsRunIn({
    projectIds,
    window: { from, to },
  }: {
    projectIds: string[];
    window: Window;
  }): Promise<OutcomeIds> {
    const outcomes = await this.peers.evaluations.countEvaluatorOutcomes({
      projectIds,
      since: from,
      until: to,
    });
    const ran = new Map<string, Set<string>>();
    for (const { projectId, evaluatorId, runs } of outcomes) {
      if (runs > 0) ran.set(projectId, (ran.get(projectId) ?? new Set()).add(evaluatorId));
    }
    return ran;
  }

  /**
   * The announced days hold for a provider's own API, not for an own address or a custom model.
   * With the provider switched off nothing is called, so there is nothing to stop.
   */
  private async modelsAtVendor({
    projectId,
    models,
  }: {
    projectId: string;
    models: readonly string[];
  }): Promise<string[]> {
    const rows = await this.peers.modelProviders.getExecutionProviders({ projectId });
    const enabled = Object.fromEntries(Object.entries(rows).filter(([, row]) => row.enabled));
    const switchedOn = new Set(Object.values(enabled).map(({ provider }) => provider));
    const providers = Object.values(rows).map((row) =>
      toSelectableProvider({ ...row, servedModels: null }),
    );
    return models.filter(
      (modelId) =>
        switchedOn.has(modelId.split("/")[0] ?? "") &&
        !isCustomModelOf({ modelId: shutdownModelOf(modelId), providers }) &&
        !isAtOwnAddress({ model: modelId, providers: enabled }),
    );
  }

  private async savedUsesOf({
    projectId,
    models,
    saved,
    ran,
  }: {
    projectId: string;
    models: readonly string[];
    saved: readonly SavedUse[];
    ran: OutcomeIds;
  }): Promise<NamedModelUse[]> {
    const counted = saved.filter(
      (use) =>
        use.projectId === projectId &&
        models.includes(use.model) &&
        (!use.needsRun || ran.get(projectId)?.has(use.id)),
    );
    const evaluatorNames = counted.some(({ kind }) => kind === "evaluators")
      ? await this.evaluatorNamesOf({ projectId })
      : new Map<string, string>();
    return onePerModel(
      counted.flatMap((use) => {
        const name = use.kind === "evaluators" ? evaluatorNames.get(use.id) : use.name;
        if (name === undefined) return [];
        return [{ kind: use.kind, model: use.model, name, path: modelUsePath(use) }];
      }),
    );
  }

  /** The names of the project's evaluators; an archived one has none, so it is not named. */
  private async evaluatorNamesOf({
    projectId,
  }: {
    projectId: string;
  }): Promise<Map<string, string>> {
    const evaluators = await this.peers.evaluators.getAll({ projectId });
    return new Map(evaluators.map(({ id, name }) => [id, name]));
  }

  private async promptUsesOf({
    projectId,
    models,
    prompts,
    sharedPromptIds,
    window,
  }: {
    projectId: string;
    models: readonly string[];
    prompts: readonly PromptModelUse[];
    sharedPromptIds: readonly string[];
    window: Window;
  }): Promise<NamedModelUse[]> {
    const own = prompts.filter((use) => use.projectId === projectId && models.includes(use.model));
    if (own.length === 0) return [];
    const usedIds = await this.peers.traces.findUsedPromptIds({ projectId, ...window });
    return onePerModel(
      own
        .filter((prompt) =>
          isPromptUsed({
            prompt,
            usedIds: prompt.isOrganizationWide ? [...usedIds, ...sharedPromptIds] : usedIds,
          }),
        )
        .map(({ promptId, model, name }) => ({
          kind: "prompts",
          model,
          name,
          path: modelUsePath({ kind: "prompts", id: promptId }),
        })),
    );
  }

  /** What every project of the organization ran, read only when one of its prompts is shared. */
  private async sharedPromptIdsUsed({
    organizationId,
    prompts,
    window,
  }: {
    organizationId: string;
    prompts: readonly PromptModelUse[];
    window: Window;
  }): Promise<string[]> {
    if (!prompts.some(({ isOrganizationWide }) => isOrganizationWide)) return [];
    const used = new Set<string>();
    await pMapLimited({
      items: await this.peers.projects.findLiveNonGovernanceIdsByOrganization({ organizationId }),
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const ids = await this.peers.traces.findUsedPromptIds({ projectId, ...window });
        for (const id of ids) used.add(id);
      },
    });
    return [...used];
  }

  /** The default models something of the project runs on. */
  private async defaultUsesOf(read: {
    projectId: string;
    models: readonly string[];
    ran: OutcomeIds;
    window: Window;
  }): Promise<DefaultModelUse[]> {
    const { projectId, models } = read;
    const resolve = async (featureKey: string): Promise<string | undefined> => {
      const found = await this.peers.modelProviders.findResolvedDefault({ projectId, featureKey });
      return found && models.includes(found.model) ? found.model : undefined;
    };
    const [judge, topics, embeddings] = await Promise.all([
      resolve("evaluator.create_default"),
      resolve("analytics.topic_clustering_llm"),
      resolve("analytics.topic_clustering_embeddings"),
    ]);
    const onModels = [
      ...new Set([judge, topics, embeddings].filter((model) => model !== undefined)),
    ];
    if (onModels.length === 0) return [];
    const monitors = await this.peers.monitors.list({ projectId });
    const [hasTopicClustering, evaluators] = await Promise.all([
      topics || embeddings ? this.clustersTopics({ ...read, monitors }) : false,
      judge || embeddings ? this.usedOnDefaults({ ...read, monitors }) : [],
    ]);
    return onModels
      .map((model) => ({
        model: shutdownModelOf(model),
        hasTopicClustering: hasTopicClustering && [topics, embeddings].includes(model),
        evaluators: evaluators.filter(
          ({ usesChatModel, usesEmbeddingsModel }) =>
            (usesChatModel && model === judge) || (usesEmbeddingsModel && model === embeddings),
        ).length,
      }))
      .filter((use) => use.hasTopicClustering || use.evaluators > 0);
  }

  /** The evaluators without a model of their own that ran, or that an enabled monitor runs. */
  private async usedOnDefaults({
    projectId,
    ran,
    monitors,
  }: {
    projectId: string;
    ran: OutcomeIds;
    monitors: Awaited<ReturnType<MonitorApi["list"]>>;
  }) {
    const onDefault = await this.peers.evaluators.findOnDefaultModel({ projectId });
    const used = new Set(ran.get(projectId));
    for (const { id, enabled, executionMode, evaluatorId } of monitors) {
      const runs = enabled && (executionMode === "ON_MESSAGE" || used.has(id));
      if (runs && evaluatorId) used.add(evaluatorId);
    }
    return onDefault.filter(({ evaluatorId }) => used.has(evaluatorId));
  }

  /** Whether a topic clustering evaluation is on, or the daily clustering ran in the window. */
  private async clustersTopics({
    projectId,
    monitors,
    window,
  }: {
    projectId: string;
    monitors: Awaited<ReturnType<MonitorApi["list"]>>;
    window: Window;
  }): Promise<boolean> {
    const isEvaluated = monitors.some(
      ({ enabled, executionMode, checkType }) =>
        enabled && executionMode === "ON_MESSAGE" && checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE,
    );
    if (isEvaluated) return true;
    const [status, moved] = await Promise.all([
      this.peers.topics.getClusteringStatus({ projectId }),
      this.peers.topics.findDefaultEvaluations({ projectId }),
    ]);
    // An evaluation that took the daily clustering over and is paused clusters nothing.
    const isMoved = moved.some(({ monitorId }) => monitors.some(({ id }) => id === monitorId));
    return !isMoved && status.lastRunAt !== null && status.lastRunAt >= window.from;
  }
}

/** An evaluator counts by its own runs; its name is read with its project. */
function evaluatorsAsSaved(uses: readonly EvaluatorModelUse[]): SavedUse[] {
  return uses.map(({ projectId, model, evaluatorId }) => ({
    projectId,
    kind: "evaluators",
    model,
    id: evaluatorId,
    name: "",
    hasQuery: false,
    needsRun: true,
  }));
}

/** Each thing once per model, a batch id counted as its model. */
function onePerModel(uses: readonly NamedModelUse[]): NamedModelUse[] {
  const found = new Map<string, NamedModelUse>();
  for (const use of uses) {
    const model = shutdownModelOf(use.model);
    found.set(`${model} ${use.path}`, { ...use, model });
  }
  return [...found.values()];
}
