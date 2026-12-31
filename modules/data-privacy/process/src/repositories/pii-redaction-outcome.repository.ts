import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";

import type { PiiModelDay } from "../rules/pii-model-financing.rules.ts";
import type { PiiFreeCallFigures } from "../rules/pii-redaction-outcome.rules.ts";

/**
 * One tallied sum: one organization's batches of one use with one outcome on one UTC day, with
 * what its unpriced calls cost. A free call's own figures carry no batch: its batch is counted
 * apart, where it ended.
 */
export type PiiRedactionOutcomeTally = PiiRedactionUsageCount & PiiFreeCallFigures;

/** Characters of every answered check, and of the evaluators and the guardrails among them. */
export type PiiCheckCharacters = Readonly<{
  characters: number;
  evaluatorCharacters: number;
  guardrailCharacters: number;
}>;

/** How batches routed to the PII redaction model ended, and their sizes, summed per day. */
export abstract class PiiRedactionOutcomeRepository {
  /**
   * Adds each tally to its day's usage row, and a trace masking one's batches to its day's
   * outcome row, creating each row on the day's first batch.
   */
  abstract addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void>;

  /** Every outcome row of the UTC days from the one `since` falls in to the one before `until`. */
  abstract findTallies(range: {
    since: number;
    until: number;
  }): Promise<PiiRedactionOutcomeCount[]>;

  /** Every usage row of the same UTC days that counts a batch. */
  abstract findUsage(range: { since: number; until: number }): Promise<PiiRedactionUsageCount[]>;

  /** One organization's use of the model on each of the same UTC days that had any. */
  abstract findModelDays(input: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiModelDay[]>;

  /** The characters of one organization's answered PII checks over the same UTC days. */
  abstract sumCheckCharacters(input: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiCheckCharacters>;

  /**
   * Whether one organization's PII evaluators or guardrails were asked on a UTC day before the one
   * `until` falls in, whatever the outcome: a refused check counts too.
   */
  abstract hasCheckUse(input: { organizationId: string; until: number }): Promise<boolean>;
}
