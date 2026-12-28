import type { MicrobatchQueuedTrace } from "../rules/evaluation-microbatch.rules.ts";

/** One monitor of one project. */
export type MicrobatchMonitorKey = Readonly<{ projectId: string; monitorId: string }>;

/** One statement a monitor revision runs: its stored query, or its conversation's end check. */
export type MicrobatchStatementKey = MicrobatchMonitorKey &
  Readonly<{ revision: number; statement: "query" | "end" }>;

/** A queued slot and its entry; an entry this release cannot read is absent. */
export type MicrobatchQueuedRead = Readonly<{
  slot: string;
  entry: MicrobatchQueuedTrace | undefined;
}>;

/** What queueing a trace did. */
export type MicrobatchEnqueueOutcome = "queued" | "present" | "full";

/**
 * The traces each trace-level online evaluation waits to check on the one-minute micro-batch,
 * shared by every worker, each in a slot: its trace, or a dependent run's (ADR-254). ADR-246.
 * Spec: modules/evaluation/specs/online-evaluation-microbatch.feature
 */
export interface EvaluationMicrobatchQueueRepository {
  /**
   * Queues a trace for the monitor and lists the project; a queued trace keeps its first entry
   * and lists its project again.
   */
  enqueue(
    input: MicrobatchMonitorKey & {
      slot: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
      /** How long the slot stays `present` after it was queued, drained or not; absent, none. */
      rememberMs?: number;
    },
  ): Promise<MicrobatchEnqueueOutcome>;
  /** The projects holding queued traces, up to `limit`. */
  findProjects(input: { limit: number }): Promise<string[]>;
  /** The monitors of a project holding queued traces. */
  findMonitors(input: { projectId: string }): Promise<string[]>;
  /** The oldest traces of a monitor due by `now`, up to `limit`. */
  takeDue(
    input: MicrobatchMonitorKey & { now: number; limit: number },
  ): Promise<MicrobatchQueuedRead[]>;
  /** Drops traces from a monitor's queue. */
  remove(input: MicrobatchMonitorKey & { slots: readonly string[] }): Promise<void>;
  /** Writes back traces checked again on a later tick, due from `dueAt`; one gone stays gone. */
  retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ slot: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void>;
  /** Drops every trace of a monitor and the monitor from its project. */
  clearMonitor(input: MicrobatchMonitorKey): Promise<void>;
  /** Keeps when a statement was first refused in a row of ticks, and answers that time. */
  keepFirstRefusal(input: MicrobatchStatementKey & { at: number }): Promise<number>;
  /** Forgets a statement's refusal: it was accepted, so the count starts over. */
  clearRefusal(input: MicrobatchStatementKey): Promise<void>;
  /** Drops the monitor from its project once its queue is empty. */
  settleMonitor(input: MicrobatchMonitorKey): Promise<void>;
  /** Drops the project from the listed projects when none of its monitors holds a trace. */
  settleProject(input: { projectId: string; now: number }): Promise<void>;
}
