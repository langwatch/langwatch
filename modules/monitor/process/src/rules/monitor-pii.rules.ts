/**
 * Whether an online evaluation runs PII detection, which is paid.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { resolveEvaluatorEngine } from "@langwatch/evaluation-contract";
import { PII_DETECTION_EVALUATOR, type Evaluator } from "@langwatch/evaluator-contract";
import type { Monitor, MonitorUpdateInput } from "@langwatch/monitor-contract";
import { toDate, type Instant } from "@langwatch/time";

/** What a write that switches PII detection on, or confirms its price, stores. */
export type PiiSwitch = { piiEnabledAt?: Instant; piiPriceConfirmedAt?: Instant };

/** Those as columns, each absent when the write leaves it as stored. */
export function piiSwitchOf({
  piiEnabledAt,
  piiPriceConfirmedAt,
}: PiiSwitch): Partial<Pick<Monitor, "piiEnabledAt" | "piiPriceConfirmedAt">> {
  return {
    ...(piiEnabledAt ? { piiEnabledAt: toDate(piiEnabledAt) } : {}),
    ...(piiPriceConfirmedAt ? { piiPriceConfirmedAt: toDate(piiPriceConfirmedAt) } : {}),
  };
}

/** The evaluator type an evaluator's config names, else the fallback. */
export function evaluatorTypeOr({
  config,
  fallback,
}: {
  config: unknown;
  fallback: string;
}): string {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return fallback;
  const type = (config as Record<string, unknown>)["evaluatorType"];
  return typeof type === "string" && type.length > 0 ? type : fallback;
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
 * Whether a save turns the evaluation into PII detection: the editor names the new check type here
 * and saves the evaluator's version after it, so the version read now is still the old judge.
 */
export function savesPiiDetectionNext({
  input,
  existing,
}: {
  input: Pick<MonitorUpdateInput, "checkType" | "confirmsPiiPrice"> & { keepsCheckType?: true };
  existing: Pick<Monitor, "checkType">;
}): boolean {
  if (input.keepsCheckType || input.checkType !== PII_DETECTION_EVALUATOR) return false;
  return existing.checkType !== PII_DETECTION_EVALUATOR || input.confirmsPiiPrice === true;
}

/**
 * Whether the upgrade's move switches this monitor off: PII detection still on from a release
 * that never told its price. One switched on since says when, so a second move leaves it on.
 */
export function moveSwitchesOff(
  monitor: Pick<Monitor, "checkType" | "enabled" | "piiEnabledAt"> &
    Parameters<typeof runsPiiDetection>[0],
): boolean {
  return monitor.enabled && !monitor.piiEnabledAt && runsPiiDetection(monitor);
}
