import {
  MICROBATCH_QUEUE_TTL_MS,
  type MicrobatchQueuedTrace,
} from "../../rules/evaluation-microbatch.rules.ts";
import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchEnqueueOutcome,
  MicrobatchMonitorKey,
  MicrobatchQueuedRead,
  MicrobatchStatementKey,
} from "../evaluation-microbatch-queue.repository.ts";

type Queued = { dueAt: number; entry: MicrobatchQueuedTrace };

/** The micro-batch queue in one process: the same semantics as Redis, whose queues also expire. */
export class MemoryEvaluationMicrobatchQueueRepository implements EvaluationMicrobatchQueueRepository {
  /** project id, then monitor id, then slot. */
  private readonly queues = new Map<string, Map<string, Map<string, Queued>>>();
  /** project id to its latest queueing. */
  private readonly projects = new Map<string, number>();
  /** Remembered slots, by project, monitor and slot, to when they are forgotten. */
  private readonly remembered = new Map<string, number>();

  /** First refusals, by project, monitor, revision and statement. */
  private readonly refusals = new Map<string, number>();

  private constructor() {}

  static create(): MemoryEvaluationMicrobatchQueueRepository {
    return new MemoryEvaluationMicrobatchQueueRepository();
  }

  private monitorsOf(projectId: string): Map<string, Map<string, Queued>> {
    const found = this.queues.get(projectId);
    if (found) return found;
    const created = new Map<string, Map<string, Queued>>();
    this.queues.set(projectId, created);
    return created;
  }

  async enqueue(
    input: MicrobatchMonitorKey & {
      slot: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
      rememberMs?: number;
    },
  ): Promise<MicrobatchEnqueueOutcome> {
    const monitors = this.monitorsOf(input.projectId);
    const queue = monitors.get(input.monitorId) ?? new Map<string, Queued>();
    const marker = `${input.projectId}\0${input.monitorId}\0${input.slot}`;
    const isRemembered =
      input.rememberMs !== undefined && (this.remembered.get(marker) ?? 0) > input.now;
    const isPresent = queue.has(input.slot) || isRemembered;
    if (!isPresent && queue.size >= input.maxQueued) return "full";
    if (!isPresent && input.rememberMs !== undefined) {
      this.remembered.set(marker, input.now + input.rememberMs);
    }
    if (!isPresent) {
      queue.set(input.slot, { dueAt: input.now, entry: structuredClone(input.entry) });
      monitors.set(input.monitorId, queue);
    }
    this.projects.set(
      input.projectId,
      Math.max(this.projects.get(input.projectId) ?? 0, input.now),
    );
    return isPresent ? "present" : "queued";
  }

  async findProjects({ limit }: { limit: number }): Promise<string[]> {
    return [...this.projects.entries()]
      .toSorted(([, a], [, b]) => a - b)
      .slice(0, limit)
      .map(([projectId]) => projectId);
  }

  async findMonitors({ projectId }: { projectId: string }): Promise<string[]> {
    return [...(this.queues.get(projectId)?.keys() ?? [])];
  }

  async takeDue(
    input: MicrobatchMonitorKey & { now: number; limit: number },
  ): Promise<MicrobatchQueuedRead[]> {
    const queue = this.queues.get(input.projectId)?.get(input.monitorId);
    if (!queue) return [];
    return [...queue.entries()]
      .filter(([, queued]) => queued.dueAt <= input.now)
      .toSorted(([a, x], [b, y]) => x.dueAt - y.dueAt || (a < b ? -1 : 1))
      .slice(0, input.limit)
      .map(([slot, queued]) => ({ slot, entry: structuredClone(queued.entry) }));
  }

  async remove(input: MicrobatchMonitorKey & { slots: readonly string[] }): Promise<void> {
    const queue = this.queues.get(input.projectId)?.get(input.monitorId);
    for (const slot of input.slots) queue?.delete(slot);
  }

  async retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ slot: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void> {
    const queue = this.queues.get(input.projectId)?.get(input.monitorId);
    for (const { slot, entry } of input.traces) {
      if (queue?.has(slot)) queue.set(slot, { dueAt: input.dueAt, entry });
    }
  }

  async clearMonitor(input: MicrobatchMonitorKey): Promise<void> {
    this.queues.get(input.projectId)?.delete(input.monitorId);
  }

  async keepFirstRefusal(input: MicrobatchStatementKey & { at: number }): Promise<number> {
    const key = refusalKeyOf(input);
    const kept = this.refusals.get(key);
    if (kept !== undefined && input.at - kept < MICROBATCH_QUEUE_TTL_MS) return kept;
    this.refusals.set(key, input.at);
    return input.at;
  }

  async clearRefusal(input: MicrobatchStatementKey): Promise<void> {
    this.refusals.delete(refusalKeyOf(input));
  }

  async settleMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const monitors = this.queues.get(input.projectId);
    if (monitors?.get(input.monitorId)?.size === 0) monitors.delete(input.monitorId);
  }

  async settleProject({ projectId }: { projectId: string; now: number }): Promise<void> {
    if ((this.queues.get(projectId)?.size ?? 0) > 0) return;
    this.projects.delete(projectId);
  }
}

function refusalKeyOf({ projectId, monitorId, revision, statement }: MicrobatchStatementKey) {
  return [projectId, monitorId, revision, statement].join("\0");
}
