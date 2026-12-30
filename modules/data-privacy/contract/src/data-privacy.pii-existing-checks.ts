/**
 * Which PII evaluators and guardrails are older than their price: without a payer those keep the
 * check inside LangWatch, and newer ones are asked for a payer.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { Temporal } from "@langwatch/time";

/** From this moment a new PII check needs a payer. Later than the release only lets more run. */
export const PII_CHECKS_PAYER_SINCE = "2027-01-12T00:00:00Z";

/** The moment in epoch ms; infinite for a text that is no moment, so every check is older. */
export function piiChecksPayerSince(since: string = PII_CHECKS_PAYER_SINCE): number {
  try {
    return Temporal.Instant.from(since).epochMilliseconds;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Whether what was made at `at`, in epoch ms, is older than the price. */
export function isBeforePiiChecksPayer({ at, since }: { at: number; since?: string }): boolean {
  return !(at >= piiChecksPayerSince(since));
}
