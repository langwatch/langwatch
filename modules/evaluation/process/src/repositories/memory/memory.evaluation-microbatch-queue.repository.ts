import type { MicrobatchQueuedTrace } from "../../rules/evaluation-microbatch.rules.ts";
import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchEnqueueOutcome,
  MicrobatchMonitorKey,
  MicrobatchQueuedRead,
} from "../evaluation-microbatch-queue.repository.ts";

type Queued = { dueAt: number; entry: MicrobatchQueuedTrace };

/** The micro-batch queue in one process: the same semantics as Redis, without expiry. */
export class MemoryEvaluationMicrobatchQueueRepository implements EvaluationMicrobatchQueueRepository {
  /** project id, then monitor id, then trace id. */
  private readonly queues = new Map<string, Map<string, Map<string, Queued>>>();
  /** project id to its latest queueing. */
  private readonly projects = new Map<string, number>();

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
      traceId: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
    },
  ): Promise<MicrobatchEnqueueOutcome> {
    const monitors = this.monitorsOf(input.projectId);
    const queue = monitors.get(input.monitorId) ?? new Map<string, Queued>();
    if (queue.has(input.traceId)) return "present";
    if (queue.size >= input.maxQueued) return "full";
    queue.set(input.traceId, { dueAt: input.now, entry: structuredClone(input.entry) });
    monitors.set(input.monitorId, queue);
    this.projects.set(
      input.projectId,
      Math.max(this.projects.get(input.projectId) ?? 0, input.now),
    );
    return "queued";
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
      .map(([traceId, queued]) => ({ traceId, entry: structuredClone(queued.entry) }));
  }

  async remove(input: MicrobatchMonitorKey & { traceIds: readonly string[] }): Promise<void> {
    const queue = this.queues.get(input.projectId)?.get(input.monitorId);
    for (const traceId of input.traceIds) queue?.delete(traceId);
  }

  async retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ traceId: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void> {
    const queue = this.queues.get(input.projectId)?.get(input.monitorId);
    for (const { traceId, entry } of input.traces) {
      if (queue?.has(traceId)) queue.set(traceId, { dueAt: input.dueAt, entry });
    }
  }

  async clearMonitor(input: MicrobatchMonitorKey): Promise<void> {
    this.queues.get(input.projectId)?.delete(input.monitorId);
  }

  async settleMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const monitors = this.queues.get(input.projectId);
    if (monitors?.get(input.monitorId)?.size === 0) monitors.delete(input.monitorId);
  }

  async settleProject({
    projectId,
    runStartedAt,
  }: {
    projectId: string;
    runStartedAt: number;
  }): Promise<void> {
    if ((this.queues.get(projectId)?.size ?? 0) > 0) return;
    const latest = this.projects.get(projectId);
    if (latest !== undefined && latest <= runStartedAt) this.projects.delete(projectId);
  }
}
