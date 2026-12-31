/**
 * Which organizations have something saved on a model that is about to shut down, across every
 * project. Whether it is still used is decided per organization afterwards.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import {
  type EvaluatorApi,
  type EvaluatorModelUse,
  runsModelAtLabel,
} from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import type { PromptApi, PromptModelUse } from "@langwatch/prompt-contract";
import type { WorkflowApi, WorkflowModelUse } from "@langwatch/workflow-contract";

import type { ModelUseKind } from "../rules/model-shutdown-mail.rules.ts";
import {
  type ModelShutdownGuardrailPeers,
  ModelShutdownGuardrailService,
} from "./model-shutdown-guardrail.service.ts";

export interface ModelShutdownCandidatePeers extends ModelShutdownGuardrailPeers {
  readonly monitors: Pick<MonitorApi, "findEnabledOnModels">;
  readonly evaluators: Pick<EvaluatorApi, "findModelUses" | "findPinnedWorkflowVersionIds">;
  readonly workflows: Pick<WorkflowApi, "findOnModels">;
  readonly prompts: Pick<PromptApi, "findOnModels">;
  readonly modelProviders: Pick<ModelProviderApi, "countDefaultsByModel">;
  readonly projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds">;
}

const PROJECT_IDS_PER_READ = 1000;
const PROJECT_READS_IN_FLIGHT = 8;

/** Something saved on a model; `needsRun` when only a use in the window makes it count. */
export type SavedModelUse = Readonly<{
  projectId: string;
  kind: ModelUseKind;
  model: string;
  id: string;
  name: string;
  hasQuery: boolean;
  /** Whether only the version an evaluator stays on names the model, and not the published one. */
  isPinned: boolean;
  needsRun: boolean;
}>;

/** What one organization has saved on the models, before its projects are read. */
export type ModelShutdownCandidate = Readonly<{
  organizationId: string;
  projects: readonly ProjectIdentity[];
  saved: readonly SavedModelUse[];
  prompts: readonly PromptModelUse[];
  hasDefaults: boolean;
  /** Every model named by any of these. */
  models: readonly string[];
  /** Why the organization could not be read; `findUses` throws it, for this organization only. */
  failure?: unknown;
}>;

export class ModelShutdownCandidateService {
  static create(peers: ModelShutdownCandidatePeers): ModelShutdownCandidateService {
    return new ModelShutdownCandidateService(peers, ModelShutdownGuardrailService.create(peers));
  }

  private constructor(
    private readonly peers: ModelShutdownCandidatePeers,
    private readonly guardrails: ModelShutdownGuardrailService,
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

  /** Online evaluations and guardrails, each at the evaluator version its label runs. */
  private async monitorsOn({
    models,
    evaluators,
  }: {
    models: readonly string[];
    evaluators: readonly EvaluatorModelUse[];
  }): Promise<SavedModelUse[]> {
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
    const isOnVirtualKey = await this.guardrails.readAttached({
      guardrails: monitors.filter(({ isGuardrail }) => isGuardrail),
    });
    return monitors.flatMap((monitor) =>
      modelsOf(monitor).map((model) => ({
        projectId: monitor.projectId,
        kind: "onlineEvaluations" as const,
        model,
        id: monitor.monitorId,
        name: monitor.name,
        hasQuery: monitor.hasQuery,
        isPinned: false,
        // A guardrail runs only when a call asks for it, or on each call of a virtual key.
        needsRun: monitor.isGuardrail && !isOnVirtualKey(monitor),
      })),
    );
  }

  private async workflowsOn({ models }: { models: readonly string[] }): Promise<SavedModelUse[]> {
    const pinnedVersionIds = await this.peers.evaluators.findPinnedWorkflowVersionIds();
    const read = (versionIds: string[]) =>
      this.peers.workflows.findOnModels({
        models,
        pinnedVersionIds: versionIds,
        publishedOnly: true,
      });
    const found = await read(pinnedVersionIds);
    const published = found.length > 0 && pinnedVersionIds.length > 0 ? await read([]) : found;
    const isPublished = (use: WorkflowModelUse) =>
      published.some((each) => each.workflowId === use.workflowId && each.model === use.model);
    return found.map((use) => ({
      projectId: use.projectId,
      kind: "workflows",
      model: use.model,
      id: use.workflowId,
      name: use.name,
      hasQuery: false,
      isPinned: !isPublished(use),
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
}

/** An evaluator counts by its own runs; its name is read with its project. */
function evaluatorsAsSaved(uses: readonly EvaluatorModelUse[]): SavedModelUse[] {
  return uses.map(({ projectId, model, evaluatorId }) => ({
    projectId,
    kind: "evaluators",
    model,
    id: evaluatorId,
    name: "",
    hasQuery: false,
    isPinned: false,
    needsRun: true,
  }));
}
