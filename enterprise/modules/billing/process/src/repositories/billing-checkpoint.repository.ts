import type { OrganizationIdPage, OrganizationIdPageInput } from "@langwatch/organization-contract";

/** Checkpoint data for the two-phase billing meter protocol. */
export interface BillingCheckpoint {
  lastReportedTotal: number;
  pendingReportedTotal: number | null;
  consecutiveFailures: number;
  /** The newest month_counted event id applied; ids are k-sortable, so compare as strings. */
  lastCountedEventId: string | null;
  /** When the pending total was written, or null when none is pending or it predates the field. */
  pendingSinceMs: number | null;
}

/** One stored checkpoint with the organization, month and meter it is kept under. */
export type BillingCheckpointRow = BillingCheckpoint & {
  organizationId: string;
  billingMonth: string;
  meter: string;
};

/**
 * Durable two-phase checkpoint: writeIntent before Stripe, confirm after, with
 * the consecutive failures the circuit breaker reads. Keyed by the Stripe
 * meter too: each meter reports its own running total, in its own unit.
 */
export abstract class BillingCheckpointRepository {
  abstract findCheckpoint(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
  }): Promise<BillingCheckpoint | null>;

  /** A page of the organizations holding any checkpoint, in id order. */
  abstract listOrganizationIds(input: OrganizationIdPageInput): Promise<OrganizationIdPage>;

  /** Every checkpoint the organization holds, on every meter, oldest month first. */
  abstract findCheckpointsOfOrganization(input: {
    organizationId: string;
  }): Promise<BillingCheckpointRow[]>;

  abstract writeIntent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    pendingReportedTotal: number;
    /** When the intent is written, kept until the total is confirmed or cleared. */
    pendingSinceMs: number;
    /** Recorded with the intent when the total came from a month_counted event. */
    countedEventId?: string;
  }): Promise<void>;

  /** Records a month_counted event as applied when its total needed no report. */
  abstract recordCountedEvent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    countedEventId: string;
  }): Promise<void>;

  abstract confirm(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
  }): Promise<void>;

  abstract clearPendingAndIncrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    consecutiveFailures: number;
  }): Promise<void>;

  abstract incrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    /** Null when the failure came before any total was chosen, as a failed price read does. */
    pendingReportedTotal: number | null;
    consecutiveFailures: number;
  }): Promise<void>;
}
