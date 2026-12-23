import type { Instant } from "@langwatch/time";

/**
 * One open incident of an alert on a query's value; `groupKey` "" names the ungrouped one.
 * `sendPendingAt` is set while its notification has not been sent, null once it has.
 */
export type ValueAlertIncident = Readonly<{
  id: string;
  groupKey: string;
  sendPendingAt: Instant | null;
}>;

/** What reclaiming a group's open claim found: the claim to send again, or why there is none. */
export type ValueAlertReclaim = ValueAlertIncident | "sent" | "pending";

/** When one group's incident last resolved, which its cooldown counts from. */
export type ValueAlertResolution = Readonly<{ groupKey: string; resolvedAt: Instant }>;

/**
 * The incidents of alerts on a query's value, one per trigger and group, on the same fire ledger
 * graph alerts write: so the fire history and the View drawer timeline read them unchanged.
 */
export abstract class ValueAlertIncidentRepository {
  /** Projects holding an active trigger whose query fires on its value. */
  abstract findProjectsWithValueAlerts(): Promise<string[]>;
  /** The trigger's open incidents; a graph alert's open incident reads as the ungrouped one. */
  abstract findOpen(input: { projectId: string; triggerId: string }): Promise<ValueAlertIncident[]>;
  /** Incidents of the trigger resolved at or after `since`. */
  abstract findResolvedSince(input: {
    projectId: string;
    triggerId: string;
    since: Instant;
  }): Promise<ValueAlertResolution[]>;
  /** The group's last resolved incident, which names the generation a new fire follows. */
  abstract findLastResolvedId(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
  }): Promise<string | null>;
  /**
   * Opens the group's incident; "already-claimed" when another check opened it first. A claim
   * made to send a notification carries `sendPendingAt` until `markSent` clears it.
   */
  abstract claimOpen(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
    sendPendingAt?: Instant;
  }): Promise<ValueAlertIncident | "already-claimed">;
  /** Takes over the group's open claim when its send is pending since before `staleBefore`. */
  abstract reclaimStale(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
    staleBefore: Instant;
    now: Instant;
  }): Promise<ValueAlertReclaim>;
  /**
   * The claim's notification went out, or will never be retried: it is no longer pending. This
   * and `deleteOpenClaim` act only while the claim is still the one made at `claimedAt`, so a
   * sender whose claim was taken over never undoes its successor's.
   */
  abstract markSent(input: { id: string; projectId: string; claimedAt: Instant }): Promise<void>;
  abstract deleteOpenClaim(input: {
    id: string;
    projectId: string;
    claimedAt: Instant;
  }): Promise<void>;
  abstract markResolved(input: { id: string; projectId: string; now: Instant }): Promise<void>;
}
