import type {
  PiiRedactionUsageBillingFact,
  PiiRedactionUsageBillingRead,
} from "../rules/pii-strict-free-allowance.rules.ts";

/**
 * data-privacy's copy of billing's usage-billed fact, one row per organization (ADR 002), folded
 * from billing's event and its catch-up.
 */
export interface PiiRedactionUsageBillingRepository {
  /** Never folded is an answer: the organization reads as free until a fact lands. */
  getUsageBilling(input: { organizationId: string }): Promise<PiiRedactionUsageBillingRead>;

  /** Keeps the fact only if it wins over the held one (`usageBillingFactWins`), atomically. */
  upsert(input: { organizationId: string } & PiiRedactionUsageBillingFact): Promise<void>;
}
