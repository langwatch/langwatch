/** Narrow, transport-neutral input for a persist-ceiling containment action. */
export type AutomationRunawayTrigger = {
  id: string;
  name: string;
  triggerKind: string;
  customGraphId: string | null;
  filterQuery: string | null;
  filters: Record<string, unknown>;
};

export type AutomationPersistCapBreach = {
  trigger: AutomationRunawayTrigger;
  projectId: string;
  count: number;
  cap: number;
  skipped: number;
  /**
   * The UTC day the breached counter belongs to (whole days since the epoch):
   * the day the matched traces occurred, so a replayed backlog breaches the
   * day it came from rather than the day it was processed.
   */
  day: number;
};

/**
 * Where a project's organization can go for a higher automation ceiling
 * (matches `@langwatch/mail`'s template). Resolved only for
 * `ceiling_reached` -- a paused automation is a mistake, not a sales moment.
 */
export type AutomationLimitNextStep =
  | {
      kind: "self_serve";
      name: string;
      url: string;
      price: number;
      currency: string;
      billingPeriod: "monthly" | "annual";
      pricedPerSeat?: boolean;
      /** Confirmed matches a day one automation may act on, on that tier. */
      dailyCeiling: number;
    }
  | { kind: "account_team"; contactUrl: string };

/** The automation matched essentially all of the project's traffic. */
export const RUNAWAY_PAUSE_REASON = "runaway_volume";

/** What we tell the customer about a runaway pause. One constant because the
 *  list's Paused badge, the view drawer's badge and its "what happens next"
 *  answer all say it; the mailer's wording is deliberately its own. */
export const RUNAWAY_PAUSE_EXPLANATION =
  "This automation matched almost every trace in the project, so we paused it. Narrow its condition, then switch it back on.";

const QUERY_REFUSED_PREFIX = "query_refused:";

/** The privacy settings hide what the automation's query reads; the gates follow the colon. */
export type QueryRefusedPauseReason = `query_refused:${string}`;

export type AutomationPauseReason = typeof RUNAWAY_PAUSE_REASON | QueryRefusedPauseReason;

/** The reason stored for a query refused for these gates, such as `query_refused:input,output`. */
export function queryRefusedPauseReason(gates: readonly string[]): QueryRefusedPauseReason {
  return `${QUERY_REFUSED_PREFIX}${gates.toSorted().join(",")}`;
}

export function isQueryRefusedPauseReason(
  reason: string | null | undefined,
): reason is QueryRefusedPauseReason {
  return reason?.startsWith(QUERY_REFUSED_PREFIX) ?? false;
}

export function isAutomationPauseReason(
  reason: string | null | undefined,
): reason is AutomationPauseReason {
  return reason === RUNAWAY_PAUSE_REASON || isQueryRefusedPauseReason(reason);
}

/** What the refused query reads, in a member's words: "trace input and output". */
export function withheldWordsOf(reason: QueryRefusedPauseReason): string {
  const gates = new Set(reason.slice(QUERY_REFUSED_PREFIX.length).split(","));
  const [input, output] = [gates.has("input"), gates.has("output")];
  if (input && output) return "trace input and output";
  if (input) return "trace input";
  return output ? "trace output" : "data";
}

/** What the member is told: why it stopped and how to switch it back on. */
export function explainAutomationPause(reason: AutomationPauseReason): string {
  if (!isQueryRefusedPauseReason(reason)) return RUNAWAY_PAUSE_EXPLANATION;
  return (
    `Paused: this query reads ${withheldWordsOf(reason)}, which your privacy settings hide from ` +
    "automations. Change the query or the privacy rule, then switch it back on."
  );
}
