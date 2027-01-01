/**
 * A judge's examples as a change leaves them (ADR-283).
 * @see modules/evaluator/specs/evaluator-judge-examples.feature
 */
import {
  EvaluatorExamplesFullError,
  EvaluatorExamplesUnavailableError,
  isJudgeAnswer,
  isJudgeEngine,
  JUDGE_EXAMPLES_MAX,
  judgeExamplesOf,
  judgeSettingsOfConfig,
  keptExampleOf,
  keptJudgeExamplesOf,
  readEvaluatorEngine,
  type EvaluatorEngine,
  type EvaluatorJudgeResultType,
  type JudgeExample,
  type JudgeExamplesChange,
} from "@langwatch/evaluator-contract";
import { isInstantEvalJudgedModelId } from "@langwatch/model-provider-contract";

import { saysTheSame } from "./evaluator-version.rules.ts";

/**
 * The examples after a change, newest last: one it no longer answers goes, an added one replaces
 * the one made from the same correction. Refused past the limit, or for an answer it cannot give.
 */
export function changedExamplesOf({
  evaluatorId,
  held,
  resultType,
  config,
  change: { add, remove },
}: {
  evaluatorId: string;
  held: readonly JudgeExample[];
  resultType: EvaluatorJudgeResultType;
  config: unknown;
  change: JudgeExamplesChange;
}): JudgeExample[] {
  const settings = judgeSettingsOfConfig({ resultType, config });
  if (!add.every(({ expected }) => isJudgeAnswer({ expected, resultType, settings }))) {
    throw new EvaluatorExamplesUnavailableError(evaluatorId);
  }
  // A judge holds a correction once: named twice in one save, the last answer counts.
  const named = new Map(add.map((example) => [example.annotationId, keptExampleOf(example)]));
  // One it already holds as it is stays in its place, so no version is written for it.
  const added = [...named.values()].filter(
    (example) => !held.some((it) => saysTheSame({ a: it, b: example })),
  );
  const gone = new Set([...remove, ...added.map(({ annotationId }) => annotationId)]);
  const { examples: kept = [] } = keptJudgeExamplesOf({ examples: held, resultType, settings });
  const others = kept.filter(({ annotationId }) => !gone.has(annotationId));
  if (added.length > 0 && others.length + added.length > JUDGE_EXAMPLES_MAX) {
    throw new EvaluatorExamplesFullError({ evaluatorId, max: JUDGE_EXAMPLES_MAX });
  }
  return [...others, ...added];
}

/** The stored engine a save starts from, with the save's change to its examples made. */
export function withChangedExamples({
  evaluatorId,
  stored,
  type,
  config,
  change,
}: {
  evaluatorId: string;
  stored: EvaluatorEngine | null;
  type: string;
  config: unknown;
  change: JudgeExamplesChange;
}): { stored: EvaluatorEngine | null } {
  const read = readEvaluatorEngine({
    type,
    config,
    engine: stored,
    isDecisionModel: isInstantEvalJudgedModelId,
  });
  if (read.kind !== "engine" || !isJudgeEngine(read.engine)) {
    if (change.add.length > 0) throw new EvaluatorExamplesUnavailableError(evaluatorId);
    return { stored };
  }
  const { resultType } = read.engine;
  const held = judgeExamplesOf(stored);
  const examples = changedExamplesOf({ evaluatorId, held, resultType, config, change });
  const judge = stored && isJudgeEngine(stored) ? stored : read.engine;
  return { stored: { ...judge, examples } };
}
