/**
 * Whether an online evaluation runs PII detection, which is paid.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { PII_DETECTION_EVALUATOR, type Evaluator } from "@langwatch/evaluator-contract";
import type { Monitor } from "@langwatch/monitor-contract";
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

/** By its evaluator's type, else by the check type of a monitor without an evaluator row. */
export function runsPiiDetection({
  checkType,
  evaluator,
}: Pick<Monitor, "checkType"> & {
  evaluator?: Pick<Evaluator, "config"> | null | undefined;
}): boolean {
  return (
    evaluatorTypeOr({ config: evaluator?.config, fallback: checkType }) === PII_DETECTION_EVALUATOR
  );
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
