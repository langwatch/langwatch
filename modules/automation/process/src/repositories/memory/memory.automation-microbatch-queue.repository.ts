import type { TriggerMicrobatchEntry } from "../../rules/automation-microbatch.rules.ts";
import {
  AutomationMicrobatchQueueRepository,
  type TriggerMicrobatchEnqueueOutcome,
  type TriggerMicrobatchQueueKey,
  type TriggerMicrobatchQueuedRead,
} from "../automation-microbatch-queue.repository.ts";

type Queued = { dueAt: number; entry: TriggerMicrobatchEntry; touched: boolean };

/** The trigger micro-batch queue in one process: the same semantics as Redis, without expiry. */
export class MemoryAutomationMicrobatchQueueRepository extends AutomationMicrobatchQueueRepository {
  /** `project id \0 subject` to its slots. */
  private readonly queues = new Map<string, Map<string, Queued>>();
  /** project id to its latest queueing. */
  private readonly projects = new Map<string, number>();

  private constructor() {
    super();
  }

  static create(): MemoryAutomationMicrobatchQueueRepository {
    return new MemoryAutomationMicrobatchQueueRepository();
  }

  private queueOf({ projectId, subject }: TriggerMicrobatchQueueKey): Map<string, Queued> {
    const key = `${projectId}\0${subject}`;
    const found = this.queues.get(key);
    if (found) return found;
    const created = new Map<string, Queued>();
    this.queues.set(key, created);
    return created;
  }

  async enqueue(
    input: TriggerMicrobatchQueueKey & {
      slot: string;
      entry: TriggerMicrobatchEntry;
      now: number;
      maxQueued: number;
    },
  ): Promise<TriggerMicrobatchEnqueueOutcome> {
    const queue = this.queueOf(input);
    const isPresent = queue.has(input.slot);
    if (!isPresent && queue.size >= input.maxQueued) return "full";
    const queued = queue.get(input.slot);
    if (queued) queued.touched = true;
    else queue.set(input.slot, { dueAt: input.now, entry: { ...input.entry }, touched: false });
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

  async takeDue(
    input: TriggerMicrobatchQueueKey & { now: number; limit: number },
  ): Promise<TriggerMicrobatchQueuedRead[]> {
    const taken = [...this.queueOf(input).entries()]
      .filter(([, queued]) => queued.dueAt <= input.now)
      .toSorted(([a, x], [b, y]) => x.dueAt - y.dueAt || (a < b ? -1 : 1))
      .slice(0, input.limit);
    for (const [, queued] of taken) queued.touched = false;
    return taken.map(([slot, queued]) => ({ slot, entry: { ...queued.entry } }));
  }

  async remove(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void> {
    const queue = this.queueOf(input);
    for (const slot of input.slots) queue.delete(slot);
  }

  async retire(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void> {
    const queue = this.queueOf(input);
    for (const slot of input.slots) {
      if (queue.get(slot)?.touched === false) queue.delete(slot);
    }
  }

  async retry(
    input: TriggerMicrobatchQueueKey & {
      entries: readonly Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>[];
      dueAt: number;
    },
  ): Promise<void> {
    const queue = this.queueOf(input);
    for (const { slot, entry } of input.entries) {
      const queued = queue.get(slot);
      if (queued) queue.set(slot, { ...queued, dueAt: input.dueAt, entry: { ...entry } });
    }
  }

  async clear(input: TriggerMicrobatchQueueKey): Promise<void> {
    this.queueOf(input).clear();
  }

  async settleProject({ projectId }: { projectId: string; now: number }): Promise<void> {
    const held =
      this.queueOf({ projectId, subject: "traces" }).size +
      this.queueOf({ projectId, subject: "evaluations" }).size;
    if (held === 0) this.projects.delete(projectId);
  }
}
