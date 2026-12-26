import type { InMemoryProcessStore } from "@langwatch/eventing";

import type { AutomationRepositories } from "../automation.repositories.ts";
import { MemoryAutomationCallCounterRepository } from "./memory.automation-call-counter.repository.ts";
import { MemoryAutomationContainmentClaimRepository } from "./memory.automation-containment-claim.repository.ts";
import { MemoryAutomationEmailCapRepository } from "./memory.automation-email-cap.repository.ts";
import { MemoryAutomationMicrobatchQueueRepository } from "./memory.automation-microbatch-queue.repository.ts";
import { MemoryAutomationPersistCapRepository } from "./memory.automation-persist-cap.repository.ts";
import { MemoryAutomationStore } from "./memory.automation.store.ts";
import { MemoryCustomGraphRepository } from "./memory.custom-graph.repository.ts";
import { MemoryEmailSuppressionNameRepository } from "./memory.email-suppression-name.repository.ts";
import { MemoryEmailSuppressionRepository } from "./memory.email-suppression.repository.ts";
import { MemoryGraphTriggerSentRepository } from "./memory.graph-trigger-sent.repository.ts";
import { MemoryTriggerFireHistoryRepository } from "./memory.trigger-fire-history.repository.ts";
import { MemoryTriggerLatestEvaluationRepository } from "./memory.trigger-latest-evaluation.repository.ts";
import { MemoryTriggerQueryRefusalRepository } from "./memory.trigger-query-refusal.repository.ts";
import { MemoryTriggerSentCensusRepository } from "./memory.trigger-sent-census.repository.ts";
import { MemoryTriggerSentRetentionRepository } from "./memory.trigger-sent-retention.repository.ts";
import { MemoryTriggerRepository } from "./memory.trigger.repository.ts";
import { MemoryValueAlertIncidentRepository } from "./memory.value-alert-incident.repository.ts";

/** The "memory" tier: every automation row the app is tested without a database. */
export class MemoryAutomationRepositories {
  static readonly requires = ["processStore"] as const;

  static create({
    processStore,
  }: Readonly<{ processStore: InMemoryProcessStore }>): AutomationRepositories {
    // One store behind all seven rows, the way one database serves them: a
    // trigger written through `triggers` is the trigger `names` answers with
    // and the trigger a graph incident is opened against.
    const memory = MemoryAutomationStore.create();

    return {
      triggers: MemoryTriggerRepository.create(memory),
      queryRefusals: MemoryTriggerQueryRefusalRepository.create(memory),
      history: MemoryTriggerFireHistoryRepository.create(memory),
      latestEvaluations: MemoryTriggerLatestEvaluationRepository.create(),
      suppressions: MemoryEmailSuppressionRepository.create(memory),
      names: MemoryEmailSuppressionNameRepository.create(memory),
      customGraphs: MemoryCustomGraphRepository.create(memory),
      graphTriggerSent: MemoryGraphTriggerSentRepository.create(memory),
      valueAlertIncidents: MemoryValueAlertIncidentRepository.create(memory),
      triggerSentRetention: MemoryTriggerSentRetentionRepository.create(memory),
      triggerSentCensus: MemoryTriggerSentCensusRepository.create(memory),
      persistCaps: MemoryAutomationPersistCapRepository.create(),
      notifyCaps: MemoryAutomationPersistCapRepository.create({ admission: true }),
      callCounter: MemoryAutomationCallCounterRepository.create(),
      containmentClaims: MemoryAutomationContainmentClaimRepository.create(),
      emailCaps: MemoryAutomationEmailCapRepository.create(),
      microbatchQueue: MemoryAutomationMicrobatchQueueRepository.create(),
      processStore,
    };
  }
}
