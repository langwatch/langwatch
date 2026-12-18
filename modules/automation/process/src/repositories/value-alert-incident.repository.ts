import type { Instant } from "@langwatch/time";

/** One open incident of an alert on a query's value; `groupKey` "" names the ungrouped one. */
export type ValueAlertIncident = Readonly<{ id: string; groupKey: string }>;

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
  /** Opens the group's incident; "already-claimed" when another check opened it first. */
  abstract claimOpen(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
  }): Promise<ValueAlertIncident | "already-claimed">;
  abstract deleteOpenClaim(input: { id: string; projectId: string }): Promise<void>;
  abstract markResolved(input: { id: string; projectId: string; now: Instant }): Promise<void>;
}
