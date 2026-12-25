import type {
  CustomGraph,
  EmailSuppression,
  Trigger,
  TriggerFire,
} from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";

import type { AnalyticsMetricSource } from "../graph-trigger-sent.repository.ts";
import type { TriggerJsonColumn } from "../trigger.repository.ts";

/** One claimed send: the row `claimSend` writes once per trigger and trace. */
interface StoredTriggerSend {
  triggerId: string;
  traceId: string;
  projectId: string;
  createdAt: Instant;
}

/** One graph-alert incident, open until it is resolved or the claim is dropped. */
interface StoredGraphTriggerSent {
  id: string;
  triggerId: string;
  projectId: string;
  customGraphId: string;
  source: AnalyticsMetricSource | undefined;
  createdAt: Instant;
  resolvedAt: Instant | null;
}

/** One incident of an alert on a query's value: per trigger and group, kept once resolved. */
interface StoredValueAlertIncident {
  id: string;
  triggerId: string;
  projectId: string;
  groupKey: string;
  createdAt: Instant;
  resolvedAt: Instant | null;
  sendPendingAt: Instant | null;
}

/**
 * The one store every memory automation repository reads and writes, so a row
 * one of them writes is the row the next one answers from - the way one
 * database serves them all.
 */
export class MemoryAutomationStore {
  static create(): MemoryAutomationStore {
    return new MemoryAutomationStore();
  }

  readonly triggers = new Map<string, Trigger>();
  /** When the first refusal in a row of a trigger's query was, by trigger id (epoch ms). */
  readonly queryRefusedAt = new Map<string, number>();
  /**
   * Columns an earlier release stored as JSON text, by trigger id: what Postgres holds as a jsonb
   * string. The row in `triggers` is what reading it answers; a test seeds the text here.
   */
  readonly triggerJsonText = new Map<string, Partial<Record<TriggerJsonColumn, string>>>();
  readonly sends: StoredTriggerSend[] = [];
  readonly fires: (TriggerFire & { projectId: string })[] = [];
  readonly suppressions: EmailSuppression[] = [];
  readonly customGraphs: (CustomGraph & { dashboardId: string | null })[] = [];
  /**
   * The boards set to Only me. This store holds no board rows, so a test names the ones whose
   * graphs automation must not reach.
   */
  readonly privateDashboardIds = new Set<string>();
  readonly graphTriggerSent: StoredGraphTriggerSent[] = [];
  readonly valueAlertIncidents: StoredValueAlertIncident[] = [];
  /** The project names an unsubscribe page renders, by project id. */
  readonly projectNames = new Map<string, string>();
}
