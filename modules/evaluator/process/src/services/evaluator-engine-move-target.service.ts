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
  type RetiredEvaluatorReading,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  azureSafetyKeysOf,
  defaultJudgeModelOf,
  isDecisionModelId,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";
import {
  engineMoveCommitMessageOf,
  type engineMovePlanOf,
  sameStoredEngine,
} from "../rules/evaluator-engine-move.rules.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** The refusals that say the project has no such model, or one its providers cannot run. */
const NO_MODEL_CODES: readonly string[] = [
  "model_not_configured",
  "model_restricted_for_feature",
  "evaluator_config_error",
];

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
   * The hosted product, where LangWatch Instant answers when the project has no model of its own
   * for Instant Evals.
   */
  isSaas: boolean;
  /** Whether the install has the OpenAI key its moderation checks ran on. */
  isOpenAiKeySet: boolean;
}>;

/** The model the judge of a retired evaluator names, and the engine it runs on. */
type JudgeModelRead =
  | Readonly<{ kind: EvaluatorJudgeEngine["kind"]; model: string }>
  | Readonly<{ kind: "none" }>;

/** What one project's move reads at most once. */
export type ProjectReads = {
  /** Whether the project may run the PII model. */
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  /** The model the judge of a retired evaluator names, or none it could. */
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
    let azure: Promise<boolean> | undefined;
    return {
      isSetUp: async (service) =>
        service === "azure_safety"
          ? (azure ??= this.#isAzureSafetySetUp(projectId))
          : !this.deps.isSaas && this.deps.isOpenAiKeySet,
      judgeModel: () => (model ??= this.#judgeModelOf(projectId)),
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
    if (plan.kind === "retired") return this.#judgeTarget({ plan, reads });
    const reading = readEvaluatorEngine({
      type: evaluator.type,
      config: evaluator.config,
      engine: evaluator.engine,
      isDecisionModel: isDecisionModelId,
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
    plan,
    reads,
  }: {
    plan: Extract<RetiredEvaluatorReading, { kind: "retired" }>;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    const asked = await reads.judgeModel();
    if (asked.kind === "none") return { kind: "left", reason: "judge_model_unavailable" };
    const { evaluatorType, settings, engine } = plan.judgeOn(asked);
    return {
      kind: "write",
      evaluatorType,
      config: { evaluatorType, settings },
      engine,
      commitMessage: engineMoveCommitMessageOf({ kind: "retired", engine }),
    };
  }

  async #isAzureSafetySetUp(projectId: string): Promise<boolean> {
    const providers = await this.deps.models.getExecutionProviders({ projectId });
    return azureSafetyKeysOf(providers).kind === "configured";
  }

  /** What a run by the retired id asks today (ADR-286). */
  async #judgeModelOf(projectId: string): Promise<JudgeModelRead> {
    const { isSaas, models } = this.deps;
    const column = await models.resolveDecisionModel({ projectId });
    const available = isSaas ? [] : await models.listDecisionModelsForProject({ projectId });
    const chosen = defaultJudgeModelOf({ isSaas, column, available });
    return chosen.kind === "decision" ? chosen : this.#projectModelOf(projectId);
  }

  /** The project's normal evaluator model, where one of its providers that are on can run it. */
  async #projectModelOf(projectId: string): Promise<JudgeModelRead> {
    try {
      const { model } = await this.deps.models.resolveModelForFeature({
        projectId,
        featureKey: PROJECT_JUDGE_FEATURE_KEY,
      });
      await this.deps.models.assertEvaluatorModelEnabled({ projectId, model });
      return { kind: "llm_judge", model };
    } catch (error) {
      if (HandledError.isHandled(error) && NO_MODEL_CODES.includes(error.code)) {
        return { kind: "none" };
      }
      throw error;
    }
  }
}
