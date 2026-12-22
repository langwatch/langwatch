import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
} from "@langwatch/evaluator-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  isDecisionModelId,
  LANGWATCH_DECISION_MODEL_ID,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";
import type { UpgradeHistoryRepository } from "../repositories/upgrade-history.repository.ts";
import {
  engineMoveCommitMessageOf,
  type engineMovePlanOf,
  LINGUA_MOVED_ENGINE,
  linguaMovedConfigOf,
  linguaMoveAllowedOf,
  linguaQuestionOf,
  rollbackReleaseOf,
  sameStoredEngine,
  type RollbackRelease,
} from "../rules/evaluator-engine-move.rules.ts";

type Deps = Readonly<{
  /** The releases the install's upgrade ledger recorded, which name its rollback target. */
  upgradeHistory: Pick<UpgradeHistoryRepository, "findSucceededReleases">;
  modelProviders: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  /** Whether LangWatch Instant's classifier is set up on this install. */
  instantJudge: Pick<InstantEvalJudgeApi, "isClassifierConfigured">;
  /** The hosted product: Cloud always moves language detection. */
  isSaas: boolean;
  /** The oldest release this image upgrades from: the rollback target when the ledger is silent. */
  oldestSupportedRelease: () => string;
}>;

/** What one project's move reads at most once, and whether a read failed and may pass later. */
export type ProjectReads = {
  decisionPick: () => Promise<DecisionPick>;
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  linguaAllowed: () => Promise<boolean>;
  transient: boolean;
};

/** The decision model a moved language check asks, and whether it is LangWatch's own. */
type DecisionPick = { model: string; onLangWatch: boolean } | null;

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
 * What an evaluator moves to, and whether this install can run it: the PII model, Instant Evals
 * and a rollback target that reads the moved model id (ADR-271 decision 2).
 */
export class EvaluatorEngineMoveTargetService {
  static create(deps: Deps): EvaluatorEngineMoveTargetService {
    return new EvaluatorEngineMoveTargetService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** Each read once per project, on first use: most projects need none of them. */
  projectReads(projectId: string): ProjectReads {
    let pick: Promise<DecisionPick> | undefined;
    let access: Promise<PiiEvaluationAccess["kind"]> | undefined;
    let lingua: Promise<boolean> | undefined;
    const reads: ProjectReads = {
      decisionPick: () => (pick ??= this.#decisionPick(projectId)),
      piiAccess: () =>
        (access ??= this.deps.privacy
          .getPiiEvaluationAccess({ projectId })
          .then(({ kind }) => kind)
          .catch(() => "unknown" as const)
          .then((kind) => {
            if (kind === "unknown") reads.transient = true;
            return kind;
          })),
      linguaAllowed: () => (lingua ??= this.#linguaMoveAllowed()),
      transient: false,
    };
    return reads;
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
    if (plan.kind === "lingua") return this.#linguaTargetOf({ evaluator, reads });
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
    if (plan.kind === "pii" && (await reads.piiAccess()) !== "available") {
      return { kind: "left", reason: "pii_model_unavailable" };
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

  async #linguaTargetOf({
    evaluator,
    reads,
  }: {
    evaluator: Evaluator;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    if (!(await reads.linguaAllowed())) {
      return { kind: "left", reason: "previous_release_cannot_read" };
    }
    const question = linguaQuestionOf(evaluator.config);
    if (question.kind === "no_question") return { kind: "left", reason: "no_move_defined" };
    const picked = await reads.decisionPick();
    if (!picked) return { kind: "left", reason: "instant_unavailable" };
    return {
      kind: "write",
      evaluatorType: "langevals/llm_boolean",
      config: linguaMovedConfigOf({ model: picked.model, prompt: question.prompt }),
      engine: LINGUA_MOVED_ENGINE,
      commitMessage: engineMoveCommitMessageOf({
        kind: "lingua",
        onLangWatch: picked.onLangWatch,
        prompt: question.prompt,
      }),
    };
  }

  /** Cloud always moves; self-hosted only when its rollback target reads the moved model id. */
  async #linguaMoveAllowed(): Promise<boolean> {
    if (this.deps.isSaas) return true;
    const ledger = await this.#ledgerRollbackRelease();
    const rollbackRelease = ledger.kind === "recorded" ? ledger.release : this.#oldestSupported();
    return linguaMoveAllowedOf({ isSaas: false, rollbackRelease });
  }

  /** The release the ledger says this install upgraded from; an unreadable ledger says none. */
  async #ledgerRollbackRelease(): Promise<RollbackRelease> {
    try {
      return rollbackReleaseOf(await this.deps.upgradeHistory.findSucceededReleases());
    } catch {
      return { kind: "no_runs" };
    }
  }

  /** An unreadable baseline counts as the oldest release, which never moves language detection. */
  #oldestSupported(): string {
    try {
      return this.deps.oldestSupportedRelease();
    } catch {
      return "0.0.0";
    }
  }

  /**
   * The project's Instant Evals model: its own decision model when that resolves, else LangWatch
   * Instant's id (never the judge router's) when its classifier is set up on this install. None
   * when it lists no decision model, its own one cannot run, or LangWatch Instant does not run.
   */
  async #decisionPick(projectId: string): Promise<DecisionPick> {
    const listed = await this.deps.modelProviders.listDecisionModelsForProject({ projectId });
    if (listed.length === 0) return null;
    const resolution = await this.deps.modelProviders.resolveDecisionModel({ projectId });
    if (resolution.kind === "own_unavailable") return null;
    if (resolution.kind === "own") return { model: resolution.model, onLangWatch: false };
    const configured = await this.deps.instantJudge.isClassifierConfigured().catch(() => false);
    if (!configured) return null;
    return { model: LANGWATCH_DECISION_MODEL_ID, onLangWatch: true };
  }
}
