import type { MicrobatchQueuedTrace } from "../rules/evaluation-microbatch.rules.ts";

/** One monitor of one project. */
export type MicrobatchMonitorKey = Readonly<{ projectId: string; monitorId: string }>;

/** A queued trace and its entry; an entry this release cannot read is absent. */
export type MicrobatchQueuedRead = Readonly<{
  traceId: string;
  entry: MicrobatchQueuedTrace | undefined;
}>;

/** What queueing a trace did. */
export type MicrobatchEnqueueOutcome = "queued" | "present" | "full";

/**
 * The traces each trace-level online evaluation waits to check on the one-minute micro-batch,
 * shared by every worker. ADR-246.
 * Spec: modules/evaluation/specs/online-evaluation-microbatch.feature
 */
export interface EvaluationMicrobatchQueueRepository {
  /** Queues a trace for the monitor and lists the project; a queued trace keeps its first entry. */
  enqueue(
    input: MicrobatchMonitorKey & {
      traceId: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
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
  remove(input: MicrobatchMonitorKey & { traceIds: readonly string[] }): Promise<void>;
  /** Writes back traces checked again on a later tick, due from `dueAt`. */
  retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ traceId: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void>;
  /** Drops every trace of a monitor and the monitor from its project. */
  clearMonitor(input: MicrobatchMonitorKey): Promise<void>;
  /** Drops the monitor from its project once its queue is empty. */
  settleMonitor(input: MicrobatchMonitorKey): Promise<void>;
  /**
   * Drops the project from the listed projects when none of its monitors holds a trace and
   * nothing was queued for it since `runStartedAt`.
   */
  settleProject(input: { projectId: string; runStartedAt: number }): Promise<void>;
}
