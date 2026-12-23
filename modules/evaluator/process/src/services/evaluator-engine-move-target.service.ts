import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveLeftReason,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";
import {
  engineMoveCommitMessageOf,
  type engineMovePlanOf,
  sameStoredEngine,
} from "../rules/evaluator-engine-move.rules.ts";

type Deps = Readonly<{
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
}>;

/** What one project's move reads at most once: whether it may run the PII model. */
export type ProjectReads = {
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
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
 * on its engine, PII detection moves only where the PII model runs (ADR-274 decision 2).
 */
export class EvaluatorEngineMoveTargetService {
  static create(deps: Deps): EvaluatorEngineMoveTargetService {
    return new EvaluatorEngineMoveTargetService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** The PII access read once per project, on first use: most projects need none. */
  projectReads(projectId: string): ProjectReads {
    let access: Promise<PiiEvaluationAccess["kind"]> | undefined;
    return {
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
}
