/**
 * Staff investigation reads over automation's sent-alert rows (ADR-202 platform functions): ids,
 * counts and times only, never a trigger's name, filters or message.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */

/** The TriggerSent prune's last runs and the rows it still has to reach. */
export type AutomationTriggerSentRetention = {
  /** How long a fire row is kept, in days. */
  retentionDays: number;
  /** When the prune process last woke (epoch ms); null when it never did. */
  lastWakeAt: number | null;
  /** When it wakes next (epoch ms); null when no wake is scheduled. */
  nextWakeAt: number | null;
  /** Prune runs in the outbox by state; the platform sweep drops delivered ones after 24 hours. */
  prunes: {
    dispatched: number;
    pending: number;
    /** Pending runs that already failed at least once. */
    retrying: number;
    dead: number;
  };
  /** The newest delivered run still kept (epoch ms); null once the 24 hour sweep took it. */
  lastFinishedPruneAt: number | null;
  /** Every TriggerSent row across every project. */
  rows: number;
  /** Rows created before the retention cutoff. */
  expiredRows: number;
  /** Expired rows the prune would delete now; its rules keep the rest (open, latest incidents). */
  prunableRows: number;
  /** The oldest row's creation time (epoch ms); null when the table is empty. */
  oldestRowAt: number | null;
};

/** One sent alert of a trigger that reads evaluations, on one trace. */
export type AutomationEvaluationAlertFire = {
  projectId: string;
  triggerId: string;
  traceId: string;
  /** When automation claimed the send for this trigger and trace (TriggerSent.createdAt). */
  firedAt: number;
};

/** Fires in `[since, until)` (epoch ms), newest first, at most `limit`. */
export type AutomationEvaluationAlertFireQuery = {
  since: number;
  until: number;
  limit: number;
};
