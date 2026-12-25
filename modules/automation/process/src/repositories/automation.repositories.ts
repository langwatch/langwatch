import type { ProcessStore } from "@langwatch/eventing";
import type { Instant } from "@langwatch/time";

import type { AutomationCallCounterRepository } from "./automation-call-counter.repository.ts";
import type { AutomationContainmentClaimRepository } from "./automation-containment-claim.repository.ts";
import type { AutomationEmailCapRepository } from "./automation-email-cap.repository.ts";
import type { AutomationMicrobatchQueueRepository } from "./automation-microbatch-queue.repository.ts";
import type { AutomationPersistCapRepository } from "./automation-persist-cap.repository.ts";
import type { CustomGraphRepository } from "./custom-graph.repository.ts";
import type { EmailSuppressionNameRepository } from "./email-suppression-name.repository.ts";
import type { EmailSuppressionRepository } from "./email-suppression.repository.ts";
import type { GraphTriggerSentRepository } from "./graph-trigger-sent.repository.ts";
import type { TriggerFireHistoryRepository } from "./trigger-fire-history.repository.ts";
import type { TriggerLatestEvaluationRepository } from "./trigger-latest-evaluation.repository.ts";
import type { TriggerQueryRefusalRepository } from "./trigger-query-refusal.repository.ts";
import type { TriggerSentCensusRepository } from "./trigger-sent-census.repository.ts";
import type { TriggerSentRetentionRepository } from "./trigger-sent-retention.repository.ts";
import type { TriggerRepository } from "./trigger.repository.ts";
import type { ValueAlertIncidentRepository } from "./value-alert-incident.repository.ts";

/**
 * The rows the automation module owns, chosen once at boot. Every one is
 * a store the module writes as well as reads, so this selection is what
 * the application is built from -- it names no store of its own.
 */
export interface AutomationRepositories {
  readonly triggers: TriggerRepository;
  /** Refusals in a row of a trigger's query, and the pause they lead to. */
  readonly queryRefusals: TriggerQueryRefusalRepository;
  readonly history: TriggerFireHistoryRepository;
  /** Each alert's latest-evaluation snapshot. */
  readonly latestEvaluations: TriggerLatestEvaluationRepository;
  readonly suppressions: EmailSuppressionRepository;
  readonly names: EmailSuppressionNameRepository;
  readonly customGraphs: CustomGraphRepository;
  readonly graphTriggerSent: GraphTriggerSentRepository;
  /** Incidents of alerts on a query's value, one per trigger and group. */
  readonly valueAlertIncidents: ValueAlertIncidentRepository;
  /** The daily prune of fire rows past retention, across every project. */
  readonly triggerSentRetention: TriggerSentRetentionRepository;
  /** Staff counts over the same table across every project (ADR-202). */
  readonly triggerSentCensus: TriggerSentCensusRepository;
  readonly persistCaps: AutomationPersistCapRepository;
  /** Today's listed matches per notify trigger, apart from the persist counters. */
  readonly notifyCaps: AutomationPersistCapRepository;
  readonly callCounter: AutomationCallCounterRepository;
  readonly containmentClaims: AutomationContainmentClaimRepository;
  readonly emailCaps: AutomationEmailCapRepository;
  /** The settled traces and results micro-batch triggers wait to check (actions.md 6.4). */
  readonly microbatchQueue: AutomationMicrobatchQueueRepository;
  /**
   * The report schedules' and the TriggerSent prune's process-manager rows, read on every role
   * (the api hosts no pipeline).
   */
  readonly processStore: Pick<ProcessStore, "findByRef" | "findMessagesByRef">;
}

export interface AutomationClock {
  now(): Instant;
}
