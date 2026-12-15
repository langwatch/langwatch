import type { AutomationEvaluationAlertFire } from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";

/** Every TriggerSent row counted against one retention cutoff. */
export type TriggerSentRetentionCount = {
  rows: number;
  /** Rows created before the cutoff. */
  expiredRows: number;
  /** Expired rows the prune's own rule would delete now. */
  prunableRows: number;
  oldestCreatedAt: Instant | null;
};

/** A trigger that sent an alert on a trace in a range, with the filters that say what it reads. */
export type TriggerSentFiredTrigger = {
  projectId: string;
  triggerId: string;
  filters: Record<string, unknown>;
  filterQuery: string | null;
};

/**
 * Staff investigation reads over the one TriggerSent table across every project (ADR-202):
 * counts, ids and times, never a trigger's name or message.
 */
export abstract class TriggerSentCensusRepository {
  /** Every row against `before`; prunable follows the prune's delete rule exactly. */
  abstract countRetention(input: { before: Instant }): Promise<TriggerSentRetentionCount>;

  /** Each trigger with a trace fire created in `[since, until)`, once. */
  abstract findTraceFiredTriggers(input: {
    since: Instant;
    until: Instant;
  }): Promise<TriggerSentFiredTrigger[]>;

  /** The named triggers' trace fires created in `[since, until)`, newest first, at most `limit`. */
  abstract findTraceFires(input: {
    triggerIds: readonly string[];
    since: Instant;
    until: Instant;
    limit: number;
  }): Promise<AutomationEvaluationAlertFire[]>;
}
