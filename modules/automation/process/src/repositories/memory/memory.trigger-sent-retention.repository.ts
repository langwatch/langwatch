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

  deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const cutoff = before.epochMilliseconds;
    const budget = { left: limit };
    const pruned =
      prune(this.memory.fires, budget, (fire) =>
        expired({
          createdAt: fire.createdAt.getTime(),
          isTrace: fire.customGraphId === null,
          resolvedAt: fire.resolvedAt?.getTime() ?? null,
          cutoff,
        }),
      ) +
      prune(this.memory.sends, budget, (send) =>
        expired({
          createdAt: send.createdAt.epochMilliseconds,
          isTrace: true,
          resolvedAt: null,
          cutoff,
        }),
      ) +
      prune(this.memory.graphTriggerSent, budget, (incident) =>
        expired({
          createdAt: incident.createdAt.epochMilliseconds,
          isTrace: false,
          resolvedAt: incident.resolvedAt?.epochMilliseconds ?? null,
          cutoff,
        }),
      );
    return Promise.resolve(pruned);
  }
}

/** The Prisma delete's rule: a trace row by its fire time, a graph row once resolved before it. */
function expired(row: {
  createdAt: number;
  isTrace: boolean;
  resolvedAt: number | null;
  cutoff: number;
}): boolean {
  if (row.createdAt >= row.cutoff) return false;
  return row.isTrace || (row.resolvedAt !== null && row.resolvedAt < row.cutoff);
}

function prune<T>(rows: T[], budget: { left: number }, isExpired: (row: T) => boolean): number {
  let deleted = 0;
  for (let index = rows.length - 1; index >= 0 && budget.left > 0; index--) {
    if (!isExpired(rows[index]!)) continue;
    rows.splice(index, 1);
    budget.left--;
    deleted++;
  }
  return deleted;
}
