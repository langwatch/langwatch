import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
  type RetiredEvaluatorService,
  type RetiredEvaluatorReading,
} from "@langwatch/evaluator-contract";
import {
  azureSafetyKeysOf,
  defaultJudgeDecisionModelOf,
  isDecisionModelId,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";
import {
  engineMoveCommitMessageOf,
  type engineMovePlanOf,
  sameStoredEngine,
} from "../rules/evaluator-engine-move.rules.ts";

type Deps = Readonly<{
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  /** The decision models a self-hosted project's own keys can run. */
  models: Pick<
    ModelProviderApi,
    "resolveDecisionModel" | "listDecisionModelsForProject" | "getExecutionProviders"
  >;
  /**
   * The hosted product, where LangWatch Instant answers when the project has no model of its own
   * for Instant Evals.
   */
  isSaas: boolean;
  /** Whether the install has the OpenAI key its moderation checks ran on. */
  isOpenAiKeySet: boolean;
}>;

/** What one project's move reads at most once. */
export type ProjectReads = {
  /** Whether the project may run the PII model. */
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  /** The decision model the judge of a retired evaluator names. */
  decisionModel: () => Promise<string>;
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
    let model: Promise<string> | undefined;
    let azure: Promise<boolean> | undefined;
    return {
      isSetUp: async (service) =>
        service === "azure_safety"
          ? (azure ??= this.#isAzureSafetySetUp(projectId))
          : !this.deps.isSaas && this.deps.isOpenAiKeySet,
      decisionModel: () => (model ??= this.#decisionModelOf(projectId)),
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

  /** The judge a retired evaluator's id and settings mean, saved as a new evaluator of it is. */
  async #judgeTarget({
    plan,
    reads,
  }: {
    plan: Extract<RetiredEvaluatorReading, { kind: "retired" }>;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    if (plan.neededService && !(await reads.isSetUp(plan.neededService))) {
      return { kind: "left", reason: "never_judged" };
    }
    const { evaluatorType, settings, engine } = plan.judgeOn(await reads.decisionModel());
    return {
      kind: "write",
      evaluatorType,
      config: { evaluatorType, settings },
      engine,
      commitMessage: engineMoveCommitMessageOf({ kind: "retired" }),
    };
  }

  async #isAzureSafetySetUp(projectId: string): Promise<boolean> {
    const providers = await this.deps.models.getExecutionProviders({ projectId });
    return azureSafetyKeysOf(providers) !== undefined;
  }

  async #decisionModelOf(projectId: string): Promise<string> {
    const { isSaas, models } = this.deps;
    const column = await models.resolveDecisionModel({ projectId });
    const available = isSaas ? [] : await models.listDecisionModelsForProject({ projectId });
    return defaultJudgeDecisionModelOf({ isSaas, column, available });
  }
}
