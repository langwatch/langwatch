import type { QueryRefusedPauseReason, Trigger } from "@langwatch/automation-contract";

/** The refused query as the run read it: a trigger saved with another one is another case. */
export type RefusedTriggerQuery = Readonly<{
  projectId: string;
  triggerId: string;
  query: string;
}>;

/** When the first refusal in a row was, or why there is none to keep. */
export type FirstRefusal =
  | Readonly<{ kind: "kept"; firstAt: number }>
  | Readonly<{ kind: "stopped" }>
  | Readonly<{ kind: "edited" }>;

/** Whether this write paused the trigger, or another writer's save came first. */
export type RefusalPause =
  | Readonly<{ kind: "paused"; trigger: Trigger }>
  | Readonly<{ kind: "overtaken" }>;

/**
 * Refusals in a row of a trigger's query, kept on the trigger's own row: each write holds only
 * while the trigger is on with that same query, so a save in between always wins.
 */
export abstract class TriggerQueryRefusalRepository {
  /**
   * Keeps `at` as the first refusal unless one is kept already. A trigger saved after `readAt`,
   * when the refused run began, is `edited`: that run is no part of its count.
   */
  abstract keepFirst(
    input: RefusedTriggerQuery & { at: number; readAt: number },
  ): Promise<FirstRefusal>;
  /** Pauses the trigger, but only while the refusal at `firstAt` still stands. */
  abstract pause(
    input: RefusedTriggerQuery & {
      firstAt: number;
      reason: QueryRefusedPauseReason;
      stoppedAt: number;
    },
  ): Promise<RefusalPause>;
  /** The query was read: the next refusal is a first one again. */
  abstract clear(input: RefusedTriggerQuery): Promise<void>;
}
