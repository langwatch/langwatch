import type { AutomationEvaluationAlertFire } from "@langwatch/automation-contract";
import { Temporal, type Instant } from "@langwatch/time";

import {
  TriggerSentCensusRepository,
  type TriggerSentFiredTrigger,
  type TriggerSentRetentionCount,
} from "../trigger-sent-census.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";
import { MemoryTriggerSentRetentionRepository } from "./memory.trigger-sent-retention.repository.ts";

/** The census over the memory twin of TriggerSent: fire history, trace claims, graph incidents. */
export class MemoryTriggerSentCensusRepository extends TriggerSentCensusRepository {
  private constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryTriggerSentCensusRepository {
    return new MemoryTriggerSentCensusRepository(memory);
  }

  countRetention({ before }: { before: Instant }): Promise<TriggerSentRetentionCount> {
    const cutoff = before.epochMilliseconds;
    const rules = MemoryTriggerSentRetentionRepository.expiryRules({ memory: this.memory, cutoff });
    const created = [
      ...this.memory.fires.map((fire) => fire.createdAt.getTime()),
      ...this.memory.sends.map((send) => send.createdAt.epochMilliseconds),
      ...this.memory.graphTriggerSent.map((incident) => incident.createdAt.epochMilliseconds),
    ];
    const prunableRows =
      this.memory.fires.filter((fire) => rules.fire(fire)).length +
      this.memory.sends.filter((send) => rules.send(send)).length +
      this.memory.graphTriggerSent.filter((incident, index) => rules.incident(incident, index))
        .length;
    const oldest = created.reduce<number | null>(
      (least, at) => (least === null || at < least ? at : least),
      null,
    );
    return Promise.resolve({
      rows: created.length,
      expiredRows: created.filter((at) => at < cutoff).length,
      prunableRows,
      oldestCreatedAt: oldest === null ? null : Temporal.Instant.fromEpochMilliseconds(oldest),
    });
  }

  findTraceFiredTriggers({
    since,
    until,
  }: {
    since: Instant;
    until: Instant;
  }): Promise<TriggerSentFiredTrigger[]> {
    const fired = new Set(
      this.sendsIn({ since, until }).map((send) => `${send.projectId}\u0000${send.triggerId}`),
    );
    return Promise.resolve(
      [...this.memory.triggers.values()]
        .filter((trigger) => fired.has(`${trigger.projectId}\u0000${trigger.id}`))
        .map((trigger) => ({
          projectId: trigger.projectId,
          triggerId: trigger.id,
          filters: trigger.filters,
          filterQuery: trigger.filterQuery,
        }))
        .toSorted((a, b) =>
          a.projectId === b.projectId
            ? a.triggerId.localeCompare(b.triggerId)
            : a.projectId.localeCompare(b.projectId),
        ),
    );
  }

  findTraceFires({
    triggerIds,
    since,
    until,
    limit,
  }: {
    triggerIds: readonly string[];
    since: Instant;
    until: Instant;
    limit: number;
  }): Promise<AutomationEvaluationAlertFire[]> {
    const named = new Set(triggerIds);
    return Promise.resolve(
      this.sendsIn({ since, until })
        .filter((send) => named.has(send.triggerId))
        .map((send) => ({
          projectId: send.projectId,
          triggerId: send.triggerId,
          traceId: send.traceId,
          firedAt: send.createdAt.epochMilliseconds,
        }))
        .toSorted((a, b) => b.firedAt - a.firedAt)
        .slice(0, limit),
    );
  }

  private sendsIn({ since, until }: { since: Instant; until: Instant }) {
    return this.memory.sends.filter(
      (send) =>
        send.createdAt.epochMilliseconds >= since.epochMilliseconds &&
        send.createdAt.epochMilliseconds < until.epochMilliseconds,
    );
  }
}
