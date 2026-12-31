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
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type {
  NamedModelUse,
  ProjectModelUses,
} from "../rules/model-shutdown-mail-content.rules.ts";
import {
  isPromptUsed,
  MODEL_USE_WINDOW_DAYS,
  type ModelUseKind,
  modelUsePath,
  shutdownModelOf,
} from "../rules/model-shutdown-mail.rules.ts";
import {
  type EvaluatorRuns,
  type ModelShutdownDefaultUsePeers,
  ModelShutdownDefaultUseService,
  type ModelUseWindow,
} from "./model-shutdown-default-use.service.ts";

export interface ModelShutdownUsePeers {
  readonly monitors: ModelShutdownDefaultUsePeers["monitors"] &
    Pick<MonitorApi, "findEnabledOnModels">;
  readonly evaluators: ModelShutdownDefaultUsePeers["evaluators"] &
    Pick<EvaluatorApi, "findModelUses" | "findPinnedWorkflowVersionIds" | "getAll">;
  readonly workflows: Pick<WorkflowApi, "findOnModels">;
  readonly prompts: Pick<PromptApi, "findOnModels">;
  readonly modelProviders: ModelShutdownDefaultUsePeers["modelProviders"] &
    Pick<ModelProviderApi, "countDefaultsByModel" | "getExecutionProviders">;
  readonly topics: ModelShutdownDefaultUsePeers["topics"];
  readonly evaluations: Pick<EvaluationApi, "countEvaluatorOutcomes">;
  readonly traces: Pick<TraceApi, "findUsedPromptIds">;
  readonly projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds">;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT_IDS_PER_READ = 1000;
const PROJECT_READS_IN_FLIGHT = 8;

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
  /** Every model named by any of these. */
  models: readonly string[];
  /** Why the organization could not be read; `findUses` throws it, for this organization only. */
  failure?: unknown;
}>;

export class ModelShutdownUseService {
  static create(peers: ModelShutdownUsePeers): ModelShutdownUseService {
    return new ModelShutdownUseService(peers, ModelShutdownDefaultUseService.create(peers));
  }

  private constructor(
    private readonly peers: ModelShutdownUsePeers,
    private readonly defaults: ModelShutdownDefaultUseService,
  ) {}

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
    const onDefaults = await this.projectsOnDefaults({
      organizationIds: [...new Set(defaults.map(({ organizationId }) => organizationId))],
    });
    const projects = await this.liveProjects({
      projectIds: [
        ...[...saved, ...prompts].map(({ projectId }) => projectId),
        ...onDefaults.projectIds,
      ],
    });
    const organizationIds = new Set([
      ...projects.map(({ organizationId }) => organizationId),
      ...onDefaults.failures.keys(),
    ]);
    return [...organizationIds].map((organizationId) => {
      const own = projects.filter((project) => project.organizationId === organizationId);
      const ids = new Set(own.map(({ id }) => id));
      const isOwn = ({ projectId }: { projectId: string }) => ids.has(projectId);
      const ownSaved = saved.filter(isOwn);
      const ownPrompts = prompts.filter(isOwn);
      const ownDefaults = defaults.filter((each) => each.organizationId === organizationId);
      return {
        organizationId,
        projects: own,
        saved: ownSaved,
        prompts: ownPrompts,
        hasDefaults: ownDefaults.length > 0,
        models: [
          ...new Set([...ownSaved, ...ownPrompts, ...ownDefaults].map(({ model }) => model)),
        ],
        failure: onDefaults.failures.get(organizationId),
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
    const { organizationId, projects, failure } = candidate;
    if (failure !== undefined) throw failure;
    const window = { from: until - MODEL_USE_WINDOW_DAYS * DAY_MS, to: until };
    const ran = await this.evaluatorsRunIn({
      projectIds: projects.map(({ id }) => id),
      window,
    });
    const sharedPrompts = await this.sharedPromptsUsed({
      organizationId,
      prompts: candidate.prompts,
      models,
      window,
    });
    const found: ProjectModelUses[] = [];
    await pMapLimited({
      items: [...projects],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (project) => {
        const atVendor = await this.modelsAtVendor({ projectId: project.id, models });
        const read = { projectId: project.id, models: atVendor, ran, window };
        const [saved, prompts, defaults] = await Promise.all([
          this.savedUsesOf({ ...read, saved: candidate.saved }),
          this.promptUsesOf({ ...read, prompts: candidate.prompts, sharedPrompts }),
          candidate.hasDefaults ? this.defaults.findDefaultUses(read) : [],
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

  /** The projects of each organization; one that cannot be read does not stop the others. */
  private async projectsOnDefaults({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<{ projectIds: string[]; failures: Map<string, unknown> }> {
    const projectIds: string[] = [];
    const failures = new Map<string, unknown>();
    await pMapLimited({
      items: [...organizationIds],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (organizationId) => {
        try {
          projectIds.push(
            ...(await this.peers.projects.findLiveNonGovernanceIdsByOrganization({
              organizationId,
            })),
          );
        } catch (error) {
          failures.set(organizationId, error);
        }
      },
    });
    return { projectIds, failures };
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
    window: ModelUseWindow;
  }): Promise<EvaluatorRuns> {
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
    ran: EvaluatorRuns;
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
    sharedPrompts,
    window,
  }: {
    projectId: string;
    models: readonly string[];
    prompts: readonly PromptModelUse[];
    sharedPrompts: readonly PromptModelUse[];
    window: ModelUseWindow;
  }): Promise<NamedModelUse[]> {
    const isOwn = (use: PromptModelUse) => use.projectId === projectId;
    const own = prompts.filter(
      (use) => isOwn(use) && !use.isOrganizationWide && models.includes(use.model),
    );
    const usedIds =
      own.length > 0 ? await this.peers.traces.findUsedPromptIds({ projectId, ...window }) : [];
    const used = own.filter((prompt) => isPromptUsed({ prompt, usedIds }));
    return onePerModel(
      [...used, ...sharedPrompts.filter(isOwn)].map(({ promptId, model, name }) => ({
        kind: "prompts",
        model,
        name,
        path: modelUsePath({ kind: "prompts", id: promptId }),
      })),
    );
  }

  /**
   * The prompts shared with the organization that a project of it ran, each at a model that this
   * project, not the prompt's own, calls at its provider.
   */
  private async sharedPromptsUsed({
    organizationId,
    prompts,
    models,
    window,
  }: {
    organizationId: string;
    prompts: readonly PromptModelUse[];
    models: readonly string[];
    window: ModelUseWindow;
  }): Promise<PromptModelUse[]> {
    const shared = prompts.filter((use) => use.isOrganizationWide && models.includes(use.model));
    if (shared.length === 0) return [];
    const used = new Set<PromptModelUse>();
    await pMapLimited({
      items: await this.peers.projects.findLiveNonGovernanceIdsByOrganization({ organizationId }),
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const usedIds = await this.peers.traces.findUsedPromptIds({ projectId, ...window });
        const ran = shared.filter((prompt) => isPromptUsed({ prompt, usedIds }));
        if (ran.length === 0) return;
        const atVendor = await this.modelsAtVendor({ projectId, models });
        for (const prompt of ran) if (atVendor.includes(prompt.model)) used.add(prompt);
      },
    });
    return [...used];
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
