/**
 * What an organization still uses of the models that are about to shut down: what ran lately and
 * what calls the provider itself, each fact from the module that owns it.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import { isAtOwnAddress, type ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptModelUse } from "@langwatch/prompt-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  NamedModelUse,
  ProjectModelUses,
} from "../rules/model-shutdown-mail-content.rules.ts";
import {
  isPromptUsed,
  MODEL_USE_WINDOW_DAYS,
  modelUsePath,
  shutdownModelOf,
} from "../rules/model-shutdown-mail.rules.ts";
import {
  type ModelShutdownCandidate,
  type ModelShutdownCandidatePeers,
  ModelShutdownCandidateService,
  type SavedModelUse,
} from "./model-shutdown-candidate.service.ts";
import {
  type EvaluatorRuns,
  type ModelShutdownDefaultUsePeers,
  ModelShutdownDefaultUseService,
  type ModelUseWindow,
} from "./model-shutdown-default-use.service.ts";

interface UsePeers {
  readonly evaluators: Pick<EvaluatorApi, "getAll">;
  readonly modelProviders: Pick<ModelProviderApi, "getExecutionProviders">;
  readonly evaluations: Pick<EvaluationApi, "countEvaluatorOutcomes">;
  readonly traces: Pick<TraceApi, "findUsedPromptIds">;
  readonly projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization">;
}

export type ModelShutdownUsePeers = UsePeers &
  ModelShutdownCandidatePeers &
  ModelShutdownDefaultUsePeers;

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT_READS_IN_FLIGHT = 8;

export class ModelShutdownUseService {
  static create(
    peers: ModelShutdownUsePeers,
    logger: Pick<Logger, "warn"> = createLogger("langwatch:ops:model-shutdown-use"),
  ): ModelShutdownUseService {
    return new ModelShutdownUseService(peers, logger, {
      candidates: ModelShutdownCandidateService.create(peers),
      defaults: ModelShutdownDefaultUseService.create(peers),
    });
  }

  private constructor(
    private readonly peers: UsePeers,
    private readonly logger: Pick<Logger, "warn">,
    private readonly parts: Readonly<{
      candidates: ModelShutdownCandidateService;
      defaults: ModelShutdownDefaultUseService;
    }>,
  ) {}

  /** The organizations with something saved on one of the models. */
  findCandidates(input: { models: readonly string[] }): Promise<ModelShutdownCandidate[]> {
    return this.parts.candidates.findCandidates(input);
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
    const ran = await this.orWhatNeedsNoRun<EvaluatorRuns>({
      read: () => this.evaluatorsRunIn({ projectIds: projects.map(({ id }) => id), window }),
      otherwise: new Map(),
      facts: { organizationId },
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
          candidate.hasDefaults ? this.parts.defaults.findDefaultUses(read) : [],
        ]);
        const named = [...saved, ...prompts].toSorted((a, b) => a.name.localeCompare(b.name));
        if (named.length + defaults.length > 0) found.push({ project, named, defaults });
      },
    });
    return found.toSorted((a, b) => a.project.name.localeCompare(b.project.name));
  }

  /**
   * What ran lately, or nothing when it cannot be read: the online evaluations and workflows that
   * run by themselves are still named, and the evaluators and prompts are not.
   */
  private async orWhatNeedsNoRun<T>({
    read,
    otherwise,
    facts,
  }: {
    read: () => Promise<T>;
    otherwise: T;
    facts: Readonly<Record<string, string>>;
  }): Promise<T> {
    try {
      return await read();
    } catch (error) {
      this.logger.warn({ error, ...facts }, "could not check which evaluators or prompts ran");
      return otherwise;
    }
  }

  private usedPromptIdsOf(input: { projectId: string } & ModelUseWindow): Promise<string[]> {
    return this.orWhatNeedsNoRun<string[]>({
      read: () => this.peers.traces.findUsedPromptIds(input),
      otherwise: [],
      facts: { projectId: input.projectId },
    });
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
   * The announced days hold for a provider's own API, its regional addresses included, and not for
   * an address of the customer's own. The address decides for a custom model too: saving OpenAI's
   * EU address adds all of its models as custom ones. A provider switched off is not called.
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
    return models.filter(
      (modelId) =>
        switchedOn.has(modelId.split("/")[0] ?? "") &&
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
    saved: readonly SavedModelUse[];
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
        const { kind, model, isPinned } = use;
        return [{ kind, model, name, path: modelUsePath(use), isPinned }];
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
    const usedIds = own.length > 0 ? await this.usedPromptIdsOf({ projectId, ...window }) : [];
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
        const usedIds = await this.usedPromptIdsOf({ projectId, ...window });
        const ran = shared.filter((prompt) => isPromptUsed({ prompt, usedIds }));
        if (ran.length === 0) return;
        const atVendor = await this.modelsAtVendor({ projectId, models });
        for (const prompt of ran) if (atVendor.includes(prompt.model)) used.add(prompt);
      },
    });
    return [...used];
  }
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
