/**
 * Whether an online evaluation runs PII detection, which is paid.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { resolveEvaluatorEngine } from "@langwatch/evaluation-contract";
import { PII_DETECTION_EVALUATOR, type Evaluator } from "@langwatch/evaluator-contract";
import type { Monitor, MonitorUpdateInput } from "@langwatch/monitor-contract";
import { type Instant, nowInstant } from "@langwatch/time";

/** The revision a switch-off writes: always after the one it read, also in the same millisecond. */
export function switchOffRevisionOf(read: Instant): Instant {
  const now = nowInstant();
  const isLater = now.epochMilliseconds > read.epochMilliseconds;
  return isLater ? now : read.add({ milliseconds: 1 });
}

/** As a run resolves it: a code or workflow evaluator never is, whatever the check type says. */
export function runsPiiDetection({
  checkType,
  evaluator,
}: Pick<Monitor, "checkType"> & {
  /** The version the monitor runs. */
  evaluator?:
    | Pick<Evaluator, "id" | "type" | "config" | "engine" | "workflowId">
    | null
    | undefined;
}): boolean {
  const type = resolveEvaluatorEngine({
    config: evaluator?.config,
    checkType,
    evaluator: evaluator ?? null,
  });
  return type === PII_DETECTION_EVALUATOR;
}

/**
 * Whether a save turns the evaluation into another judge: the editor names its check type here and
 * saves the evaluator's version after it, so the version read now still detects PII.
 */
export function savesOtherJudgeNext({
  input,
  existing,
}: {
  input: Pick<MonitorUpdateInput, "checkType"> & { keepsCheckType?: true };
  existing: Pick<Monitor, "checkType">;
}): boolean {
  if (input.keepsCheckType || input.checkType === existing.checkType) return false;
  return input.checkType !== PII_DETECTION_EVALUATOR;
}

/**
 * Whether a save turns the evaluation into PII detection: the editor names the new check type here
 * and saves the evaluator's version after it, so the version read now is still the old judge.
 */
export function savesPiiDetectionNext({
  input,
  existing,
  isLatestPii,
}: {
  input: Pick<MonitorUpdateInput, "checkType"> & { keepsCheckType?: true };
  existing: Pick<Monitor, "checkType">;
  /** The latest version detects already, so none is still to be saved and the label decides. */
  isLatestPii: boolean;
}): boolean {
  if (input.keepsCheckType || input.checkType !== PII_DETECTION_EVALUATOR) return false;
  return !isLatestPii && existing.checkType !== PII_DETECTION_EVALUATOR;
}
