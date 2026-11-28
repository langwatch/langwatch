import type { Instant } from "@langwatch/time";

import { TriggerSentRetentionRepository } from "../trigger-sent-retention.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";

/** Prunes the memory fire history, where a row with no custom graph is a trace fire. */
export class MemoryTriggerSentRetentionRepository extends TriggerSentRetentionRepository {
  private constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryTriggerSentRetentionRepository {
    return new MemoryTriggerSentRetentionRepository(memory);
  }

  deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const cutoff = before.epochMilliseconds;
    let deleted = 0;
    for (let index = this.memory.fires.length - 1; index >= 0 && deleted < limit; index--) {
      const fire = this.memory.fires[index]!;
      const expired =
        fire.createdAt.getTime() < cutoff &&
        (fire.customGraphId === null ||
          (fire.resolvedAt !== null && fire.resolvedAt.getTime() < cutoff));
      if (!expired) continue;
      this.memory.fires.splice(index, 1);
      deleted++;
    }
    return Promise.resolve(deleted);
  }
}
