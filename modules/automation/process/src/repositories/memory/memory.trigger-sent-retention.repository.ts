import type { Instant } from "@langwatch/time";

import { TriggerSentRetentionRepository } from "../trigger-sent-retention.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";

/** The memory twin of the one TriggerSent table: fire history, trace claims and graph incidents. */
export class MemoryTriggerSentRetentionRepository extends TriggerSentRetentionRepository {
  private constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryTriggerSentRetentionRepository {
    return new MemoryTriggerSentRetentionRepository(memory);
  }

  /** The prune's rule per memory row, which the memory census counts by too. */
  static expiryRules(input: {
    memory: MemoryAutomationStore;
    cutoff: number;
  }): ReturnType<typeof expiryRulesOver> {
    return expiryRulesOver(input);
  }

  deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const rules = expiryRulesOver({ memory: this.memory, cutoff: before.epochMilliseconds });
    const budget = { left: limit };
    const pruned =
      prune(this.memory.fires, budget, rules.fire) +
      prune(this.memory.sends, budget, rules.send) +
      prune(this.memory.graphTriggerSent, budget, rules.incident);
    return Promise.resolve(pruned);
  }
}

type MemoryRows = MemoryAutomationStore;

/** Which memory rows the prune deletes against `cutoff`, one predicate per twin array. */
function expiryRulesOver({ memory, cutoff }: { memory: MemoryRows; cutoff: number }): {
  fire: (fire: MemoryRows["fires"][number]) => boolean;
  send: (send: MemoryRows["sends"][number]) => boolean;
  incident: (incident: MemoryRows["graphTriggerSent"][number], index: number) => boolean;
} {
  return {
    fire: (fire) =>
      expired({
        createdAt: fire.createdAt.getTime(),
        isGraphIncident: fire.customGraphId !== null,
        resolvedAt: fire.resolvedAt?.getTime() ?? null,
        hasNewer: memory.fires.some(
          (other) =>
            other.triggerId === fire.triggerId &&
            other.customGraphId === fire.customGraphId &&
            other.resolvedAt !== null &&
            (other.createdAt.getTime() > fire.createdAt.getTime() ||
              (other.createdAt.getTime() === fire.createdAt.getTime() && other.id > fire.id)),
        ),
        cutoff,
      }),
    send: (send) =>
      expired({
        createdAt: send.createdAt.epochMilliseconds,
        isGraphIncident: false,
        resolvedAt: null,
        hasNewer: false,
        cutoff,
      }),
    incident: (incident, index) =>
      expired({
        createdAt: incident.createdAt.epochMilliseconds,
        isGraphIncident: true,
        resolvedAt: incident.resolvedAt?.epochMilliseconds ?? null,
        // The latest incident is the last one stored, as findLatestForGraphAlert reads it.
        hasNewer: memory.graphTriggerSent
          .slice(index + 1)
          .some(
            (other) =>
              other.triggerId === incident.triggerId &&
              other.customGraphId === incident.customGraphId &&
              other.projectId === incident.projectId &&
              other.resolvedAt !== null,
          ),
        cutoff,
      }),
  };
}

/**
 * The Prisma delete's rule: a row with no custom graph (trace or report fire) by its fire time; a
 * graph incident once resolved before it, and only while a newer resolved row of its trigger and
 * graph exists, which the next fire digest chains from; an open claim may still be dropped.
 */
function expired(row: {
  createdAt: number;
  isGraphIncident: boolean;
  resolvedAt: number | null;
  hasNewer: boolean;
  cutoff: number;
}): boolean {
  if (row.createdAt >= row.cutoff) return false;
  if (!row.isGraphIncident) return true;
  return row.resolvedAt !== null && row.resolvedAt < row.cutoff && row.hasNewer;
}

function prune<T>(
  rows: T[],
  budget: { left: number },
  isExpired: (row: T, index: number) => boolean,
): number {
  let deleted = 0;
  for (let index = rows.length - 1; index >= 0 && budget.left > 0; index--) {
    if (!isExpired(rows[index]!, index)) continue;
    rows.splice(index, 1);
    budget.left--;
    deleted++;
  }
  return deleted;
}
