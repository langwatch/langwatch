/**
 * Who gets Strict's first $1.00 free, and how much is left: the one rule (ADR 002).
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import { PII_STRICT_FREE_ALLOWANCE_NANO_USD } from "@langwatch/data-privacy-contract/pii-redaction-spend";

/** Billing's usage-billed fact as data-privacy holds it. */
export type PiiRedactionUsageBillingFact = Readonly<{
  usageBilled: boolean;
  /** An active subscription on a paid plan, billed by the meter or not. */
  paidPlan: boolean;
  occurredAtMs: number;
  fromCatchUp: boolean;
}>;

/** The fact held for an organization, or none yet. */
export type PiiRedactionUsageBillingRead =
  | Readonly<{ outcome: "folded"; usageBilled: boolean; paidPlan: boolean }>
  | Readonly<{ outcome: "never_folded" }>;

/**
 * Usage billed pays on the monthly bill; on a paid plan the meter does not bill (tiered) is
 * uncapped, as today (an open question in ADR 002); anything else, or no fact, is free.
 */
export type PiiStrictFreeAllowance =
  | Readonly<{ kind: "billed" }>
  | Readonly<{ kind: "paid_unbilled" }>
  | Readonly<{ kind: "free"; spentNanoUsd: number; leftNanoUsd: number }>;

export function piiStrictFreeAllowanceOf({
  usageBilling,
  spentNanoUsd,
}: {
  usageBilling: PiiRedactionUsageBillingRead;
  spentNanoUsd: number;
}): PiiStrictFreeAllowance {
  if (usageBilling.outcome === "folded" && usageBilling.usageBilled) return { kind: "billed" };
  if (usageBilling.outcome === "folded" && usageBilling.paidPlan) return { kind: "paid_unbilled" };
  return {
    kind: "free",
    spentNanoUsd,
    leftNanoUsd: Math.max(0, PII_STRICT_FREE_ALLOWANCE_NANO_USD - spentNanoUsd),
  };
}

/**
 * Whether a folded fact replaces the held one: the newest stamp wins, and a real fact wins a tie
 * over a catch-up (ADR-174 decision 17), as the Instant Evals judge folds the same fact.
 */
export function usageBillingFactWins({
  held,
  incoming,
}: {
  held: Pick<PiiRedactionUsageBillingFact, "occurredAtMs" | "fromCatchUp"> | null;
  incoming: Pick<PiiRedactionUsageBillingFact, "occurredAtMs" | "fromCatchUp">;
}): boolean {
  if (held === null) return true;
  if (incoming.occurredAtMs !== held.occurredAtMs) {
    return incoming.occurredAtMs > held.occurredAtMs;
  }
  return held.fromCatchUp && !incoming.fromCatchUp;
}
