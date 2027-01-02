import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  readEvaluatorEngine,
  readRetiredEvaluator,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
  type EvaluatorJudgeEngine,
  type RetiredEvaluatorService,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  azureSafetyKeysOf,
  defaultJudgeModelOf,
  isInstantEvalJudgedModelId,
  isShutDownFor,
  type ModelProviderApi,
  type ModelProviderExecution,
  upcomingShutdownFor,
} from "@langwatch/model-provider-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";
import {
  engineMoveCommitMessageOf,
  type engineMovePlanOf,
  sameStoredEngine,
} from "../rules/evaluator-engine-move.rules.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** The refusals that say the project has no such model. */
const NO_MODEL_CODES: readonly string[] = ["model_not_configured", "model_restricted_for_feature"];

type Deps = Readonly<{
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  /** The models a self-hosted project's own keys can run, and whether it has Azure Safety keys. */
  models: Pick<
    ModelProviderApi,
    | "resolveDecisionModel"
    | "listDecisionModelsForProject"
    | "resolveModelForFeature"
    | "assertEvaluatorModelEnabled"
    | "getExecutionProviders"
  >;
  /**
   * The hosted product, where a moved check keeps the model that answers it today.
   */
  isSaas: boolean;
  /** Whether the install has the OpenAI key its moderation checks ran on. */
  isOpenAiKeySet: boolean;
}>;

/** The model the judge of a retired evaluator names, and the engine it runs on. */
type JudgeModelRead =
  | Readonly<{ kind: EvaluatorJudgeEngine["kind"]; model: string }>
  | Readonly<{ kind: "none" }>;

type ReadProviders = () => Promise<Record<string, ModelProviderExecution>>;

/** What one project's move reads at most once. */
export type ProjectReads = {
  /** The project's provider rows. */
  providers: ReadProviders;
  /** Whether the project may run the PII model. */
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  /** The model a retired evaluator's judge names where its own saved one does not, or none. */
  judgeModel: () => Promise<JudgeModelRead>;
  /** Whether the service a retired evaluator sent its texts to is set up for the project. */
  isSetUp: (service: RetiredEvaluatorService) => Promise<boolean>;
};

/** A candidate's plan: what the move would do with its type. */
export type CandidatePlan = Exclude<ReturnType<typeof engineMovePlanOf>, { kind: "not_candidate" }>;

/** The version a move writes: its config, its engine and its history line. */
export type MoveTarget =
  | {
      kind: "write";
      evaluatorType: string;
      config: EvaluatorConfig;
      engine: EvaluatorEngine;
      commitMessage: string;
    }
  | { kind: "already_moved"; engine: EvaluatorEngine }
  | { kind: "left"; reason: EvaluatorEngineMoveLeftReason };

/**
 * What an evaluator moves to, and whether this install can run it: an LLM judge keeps its config
 * on its engine, PII detection moves only where the PII model runs (ADR-274 decision 2), and a
 * retired evaluator becomes the judge its settings mean (ADR-286).
 */
export class EvaluatorEngineMoveTargetService {
  static create(deps: Deps): EvaluatorEngineMoveTargetService {
    return new EvaluatorEngineMoveTargetService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** Each read once per project, on first use: most projects need none. */
  projectReads(projectId: string): ProjectReads {
    let access: Promise<PiiEvaluationAccess["kind"]> | undefined;
    let model: Promise<JudgeModelRead> | undefined;
    let rows: ReturnType<ReadProviders> | undefined;
    const providers = () => (rows ??= this.deps.models.getExecutionProviders({ projectId }));
    return {
      providers,
      isSetUp: async (service) =>
        service === "azure_safety"
          ? azureSafetyKeysOf(await providers()).kind === "configured"
          : !this.deps.isSaas && this.deps.isOpenAiKeySet,
      judgeModel: () => (model ??= this.#judgeModelOf({ projectId, providers })),
      piiAccess: () =>
        (access ??= this.deps.privacy
          .getPiiEvaluationAccess({ projectId })
          .then(({ kind }) => kind)
          .catch(() => "unknown" as const)),
    };
  }

  async targetOf({
    evaluator,
    plan,
    latest,
    reads,
  }: {
    evaluator: Evaluator;
    plan: CandidatePlan;
    latest: EvaluatorVersionRecord | undefined;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    if (await this.#neverJudged({ plan, reads })) return { kind: "left", reason: "never_judged" };
    if (plan.kind === "left") return { kind: "left", reason: plan.reason };
    if (plan.kind === "retired") {
      return this.#judgeTarget({ projectId: evaluator.projectId, plan, reads });
    }
    const reading = readEvaluatorEngine({
      type: evaluator.type,
      config: evaluator.config,
      engine: evaluator.engine,
      isDecisionModel: isInstantEvalJudgedModelId,
    });
    // A catalogue type always derives an engine; this guards a catalogue that lost the type.
    if (reading.kind !== "engine") return { kind: "left", reason: "no_move_defined" };
    const { engine } = reading;
    const done =
      latest !== undefined &&
      sameStoredEngine(latest.engine, engine) &&
      sameStoredEngine(evaluator.engine, engine);
    if (done) return { kind: "already_moved", engine };
    if (plan.kind === "pii") {
      const access = await reads.piiAccess();
      if (access === "unknown") return { kind: "left", reason: "pii_access_unreadable" };
      if (access !== "available") return { kind: "left", reason: "pii_model_unavailable" };
    }
    return {
      kind: "write",
      evaluatorType: plan.evaluatorType,
      config: (evaluator.config ?? {}) as EvaluatorConfig,
      engine,
      commitMessage: engineMoveCommitMessageOf(
        plan.kind === "pii" ? { kind: "pii" } : { kind: "judge", engine },
      ),
    };
  }

  /** Whether the service a retired id needs is not set up, whatever its settings say. */
  async #neverJudged({ plan, reads }: { plan: CandidatePlan; reads: ProjectReads }) {
    const { evaluatorType } = plan;
    const reading = readRetiredEvaluator({ evaluatorType, settings: undefined });
    if (reading.kind !== "retired" || !reading.neededService) return false;
    return !(await reads.isSetUp(reading.neededService));
  }

  /** The judge a retired evaluator's id and settings mean, saved as a new evaluator of it is. */
  async #judgeTarget({
    projectId,
    plan,
    reads,
  }: {
    projectId: string;
    plan: Extract<CandidatePlan, { kind: "retired" }>;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    const normal = await reads.judgeModel();
    const { providers } = reads;
    const { savedModel: saved, hasOtherModels } = plan;
    // A customer's model is never changed for them, nor two of them made one (ADR-286).
    const keepsModel = this.deps.isSaas && normal.kind !== "decision";
    if (keepsModel && hasOtherModels) return { kind: "left", reason: "monitor_settings_differ" };
    const asked = await this.#savedModelOver({ projectId, saved, normal, providers });
    if (asked.kind === "none") return { kind: "left", reason: "judge_model_unavailable" };
    const { evaluatorType, settings, engine } = plan.judgeOn(asked);
    // Saved without a model, a judge asks the project's normal one, whatever that is later.
    const { model: _projectModel, ...onProjectModel } = settings;
    const isPinned = !keepsModel || asked.model === saved;
    return {
      kind: "write",
      evaluatorType,
      config: { evaluatorType, settings: isPinned ? settings : onProjectModel },
      engine,
      commitMessage: engineMoveCommitMessageOf({ kind: "retired", engine }),
    };
  }

  /**
   * The chat model a check was saved with, where the project can call it; else the other one. A
   * moved judge has no other model to fall back to, so off cloud the one of two that ends later is
   * kept.
   */
  async #savedModelOver({
    projectId,
    saved: model,
    normal,
    providers: read,
  }: {
    projectId: string;
    saved: string | undefined;
    normal: JudgeModelRead;
    providers: ReadProviders;
  }): Promise<JudgeModelRead> {
    if (!model || normal.kind === "decision") return normal;
    if (!(await this.#canCall({ projectId, model, providers: read }))) return normal;
    const asked = { kind: "llm_judge", model } as const;
    if (this.deps.isSaas) return asked;
    const providers = await read();
    const ends = upcomingShutdownFor({ model, providers });
    if (!ends.isUpcoming || normal.kind === "none") return asked;
    const other = upcomingShutdownFor({ model: normal.model, providers });
    return other.isUpcoming && other.date <= ends.date ? asked : normal;
  }

  /** Whether a chat model still answers and a provider the project has on serves it. */
  async #canCall({
    projectId,
    model,
    providers: read,
  }: {
    projectId: string;
    model: string;
    providers: ReadProviders;
  }): Promise<boolean> {
    if (isInstantEvalJudgedModelId(model)) return false;
    const providers = await read();
    if (isShutDownFor({ model, providers })) return false;
    try {
      await this.deps.models.assertEvaluatorModelEnabled({ projectId, model, providers });
      return true;
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "evaluator_config_error") return false;
      throw error;
    }
  }

  /**
   * What a run by the retired id asks (ADR-286), but for a model of a provider nobody chose: a run
   * may ask one today, a saved judge waits for a model the project picked.
   */
  async #judgeModelOf(project: {
    projectId: string;
    providers: ReadProviders;
  }): Promise<JudgeModelRead> {
    const { projectId } = project;
    const { isSaas, models } = this.deps;
    const column = await models.resolveDecisionModel({ projectId });
    const available = isSaas ? [] : await models.listDecisionModelsForProject({ projectId });
    const chosen = defaultJudgeModelOf({ isSaas, column, available });
    return chosen.kind === "decision" ? chosen : this.#projectModelOf(project);
  }

  /** The project's normal evaluator model, where one of its providers that are on can run it. */
  async #projectModelOf(project: {
    projectId: string;
    providers: ReadProviders;
  }): Promise<JudgeModelRead> {
    const { projectId } = project;
    try {
      const { model } = await this.deps.models.resolveModelForFeature({
        projectId,
        featureKey: PROJECT_JUDGE_FEATURE_KEY,
      });
      return (await this.#canCall({ ...project, model }))
        ? { kind: "llm_judge", model }
        : { kind: "none" };
    } catch (error) {
      if (HandledError.isHandled(error) && NO_MODEL_CODES.includes(error.code)) {
        return { kind: "none" };
      }
      throw error;
    }
  }
}
