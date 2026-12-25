import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  LANGUAGE_DETECTION_FAIL_ON,
  languageDetectionQuestionOf,
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
} from "@langwatch/evaluator-contract";
import {
  isDecisionModelId,
  isOwnDecisionModelId,
  LANGWATCH_WRITTEN_MODEL_ID,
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
  models: Pick<ModelProviderApi, "listDecisionModelsForProject">;
  /** The hosted product, where LangWatch Instant always answers. */
  isSaas: boolean;
}>;

/** What one project's move reads at most once. */
export type ProjectReads = {
  /** Whether the project may run the PII model. */
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  /** The decision model a moved language check names. */
  decisionModel: () => Promise<string>;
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
 * language check becomes the decision question its settings ask (ADR-286).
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
    return {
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
    if (plan.kind === "language") return this.#languageTarget({ evaluator, reads });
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

  /** The config a new evaluator of the "Replies in the right language" template is saved with. */
  async #languageTarget({
    evaluator,
    reads,
  }: {
    evaluator: Evaluator;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    const config = (evaluator.config ?? {}) as EvaluatorConfig & { settings?: unknown };
    const { prompt } = languageDetectionQuestionOf(config.settings);
    const evaluatorType = "langevals/llm_boolean";
    return {
      kind: "write",
      evaluatorType,
      config: {
        ...config,
        evaluatorType,
        settings: { model: await reads.decisionModel(), prompt },
      },
      engine: {
        kind: "decision",
        resultType: "pass_fail",
        failOn: [...LANGUAGE_DETECTION_FAIL_ON],
      },
      commitMessage: engineMoveCommitMessageOf({ kind: "language" }),
    };
  }

  /** LangWatch Instant, except on a self-hosted project whose own keys run a decision model. */
  async #decisionModelOf(projectId: string): Promise<string> {
    if (this.deps.isSaas) return LANGWATCH_WRITTEN_MODEL_ID;
    const models = await this.deps.models.listDecisionModelsForProject({ projectId });
    return (
      models.find(({ value }) => isOwnDecisionModelId(value))?.value ?? LANGWATCH_WRITTEN_MODEL_ID
    );
  }
}
