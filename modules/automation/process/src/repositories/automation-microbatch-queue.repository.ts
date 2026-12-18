import type { TriggerQuerySubject } from "@langwatch/automation-contract";

import type { TriggerMicrobatchEntry } from "../rules/automation-microbatch.rules.ts";

/** One subject's queue of one project: its settled traces, or its results. */
export type TriggerMicrobatchQueueKey = Readonly<{
  projectId: string;
  subject: TriggerQuerySubject;
}>;

/** A queued slot and its entry; an entry this release cannot read is absent. */
export type TriggerMicrobatchQueuedRead = Readonly<{
  slot: string;
  entry: TriggerMicrobatchEntry | undefined;
}>;

export type TriggerMicrobatchEnqueueOutcome = "queued" | "present" | "full";

/**
 * The traces and results a project's micro-batch triggers wait to check on the one-minute tick,
 * shared by every worker and every trigger of the project (actions.md 6.4).
 * Spec: modules/automation/specs/trigger-query-microbatch.feature
 */
export abstract class AutomationMicrobatchQueueRepository {
  /** Queues a slot and lists the project; a queued slot keeps its first entry, marked touched. */
  abstract enqueue(
    input: TriggerMicrobatchQueueKey & {
      slot: string;
      entry: TriggerMicrobatchEntry;
      now: number;
      maxQueued: number;
    },
  ): Promise<TriggerMicrobatchEnqueueOutcome>;
  /** The projects holding queued slots, oldest listing first, up to `limit`. */
  abstract findProjects(input: { limit: number }): Promise<string[]>;
  /** The oldest slots due by `now`, up to `limit`. */
  abstract takeDue(
    input: TriggerMicrobatchQueueKey & { now: number; limit: number },
  ): Promise<TriggerMicrobatchQueuedRead[]>;
  /** Drops slots from the queue. */
  abstract remove(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void>;
  /**
   * Drops slots a run read, except one queued again since `takeDue` returned it: that later
   * activity stays queued for the next read, as one slot still.
   */
  abstract retire(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void>;
  /** Writes back slots checked again on a later tick, due from `dueAt`; one gone stays gone. */
  abstract retry(
    input: TriggerMicrobatchQueueKey & {
      entries: readonly Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>[];
      dueAt: number;
    },
  ): Promise<void>;
  /** Drops every slot of one subject. */
  abstract clear(input: TriggerMicrobatchQueueKey): Promise<void>;
  /** Drops the project from the listed projects when neither subject holds a slot. */
  abstract settleProject(input: { projectId: string; now: number }): Promise<void>;
}
