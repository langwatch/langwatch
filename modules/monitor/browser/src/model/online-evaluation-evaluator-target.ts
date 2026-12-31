/**
 * The evaluator an online evaluation runs once saved, and the deploy label that goes with it.
 * Pure.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import type { JudgeDraft } from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "./online-evaluation-edit.ts";
import { savedLabelOf } from "./online-evaluation-opened-draft.ts";

/** The saved evaluator an evaluation points at once saved; undefined for one a save creates. */
export function targetEvaluatorOf({
  judge,
  origin,
}: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): string | undefined {
  if (judge.engine === "specialised") return judge.saved?.id;
  return origin?.isJudgeReadOnly ? undefined : origin?.evaluatorId;
}

/** Whether an edit keeps the evaluator it runs, writing it or not, rather than another one. */
export function keepsEvaluatorOf(input: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): boolean {
  const target = targetEvaluatorOf(input);
  return target !== undefined && target === input.origin?.evaluatorId;
}

/** Whether an edit moves the evaluation from its evaluator to another, which has its own age. */
export function replacesEvaluatorOf(input: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): boolean {
  const from = input.origin?.evaluatorId;
  const target = targetEvaluatorOf(input);
  return from !== undefined && target !== undefined && target !== from;
}

/** A label belongs to one evaluator, so another one starts on its latest version. */
export function labelAfterJudge({
  label,
  judge,
  next,
  origin,
}: {
  label: string | undefined;
  judge: JudgeDraft;
  next: JudgeDraft;
  origin: EditOrigin | undefined;
}): string | undefined {
  const target = targetEvaluatorOf({ judge: next, origin });
  if (target === targetEvaluatorOf({ judge, origin })) return label;
  return target === origin?.evaluatorId ? savedLabelOf(origin) : undefined;
}
