import type { QueryRefusedPauseReason, Trigger } from "@langwatch/automation-contract";
import { nowInstant, Temporal, toDate } from "@langwatch/time";

import {
  TriggerQueryRefusalRepository,
  type FirstRefusal,
  type RefusalPause,
  type RefusedTriggerQuery,
} from "../trigger-query-refusal.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";

export class MemoryTriggerQueryRefusalRepository extends TriggerQueryRefusalRepository {
  private constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryTriggerQueryRefusalRepository {
    return new MemoryTriggerQueryRefusalRepository(memory);
  }

  keepFirst(input: RefusedTriggerQuery & { at: number; readAt: number }): Promise<FirstRefusal> {
    const row = this.runningOf(input);
    if (!row) return Promise.resolve({ kind: "stopped" });
    if (row.query !== input.query || row.updatedAt.getTime() > input.readAt) {
      return Promise.resolve({ kind: "edited" });
    }
    const firstAt = this.memory.queryRefusedAt.get(row.id) ?? input.at;
    this.memory.queryRefusedAt.set(row.id, firstAt);
    return Promise.resolve({ kind: "kept", firstAt });
  }

  pause(
    input: RefusedTriggerQuery & {
      firstAt: number;
      reason: QueryRefusedPauseReason;
      stoppedAt: number;
    },
  ): Promise<RefusalPause> {
    const row = this.runningOf(input);
    const stands =
      row?.query === input.query && this.memory.queryRefusedAt.get(row.id) === input.firstAt;
    if (!row || !stands) return Promise.resolve({ kind: "overtaken" });
    const trigger = {
      ...row,
      active: false,
      pausedReason: input.reason,
      pausedAt: toDate(Temporal.Instant.fromEpochMilliseconds(input.stoppedAt)),
      updatedAt: toDate(nowInstant()),
    };
    this.memory.triggers.set(row.id, trigger);
    this.memory.queryRefusedAt.delete(row.id);
    return Promise.resolve({ kind: "paused", trigger });
  }

  clear(input: RefusedTriggerQuery): Promise<void> {
    const row = this.memory.triggers.get(input.triggerId);
    if (row?.projectId === input.projectId && row.query === input.query) {
      this.memory.queryRefusedAt.delete(row.id);
    }
    return Promise.resolve();
  }

  private runningOf({ projectId, triggerId }: RefusedTriggerQuery): Trigger | undefined {
    const row = this.memory.triggers.get(triggerId);
    return row?.projectId === projectId && row.active && !row.deleted ? row : undefined;
  }
}
