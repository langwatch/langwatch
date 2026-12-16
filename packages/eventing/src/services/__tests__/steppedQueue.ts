import type {
  DeduplicationConfig,
  EventSourcedQueueDefinition,
  EventSourcedQueueProcessor,
  QueueSendOptions,
} from "../../queues/index.ts";

type Payload = Record<string, unknown>;

interface StagedJob {
  payload: Payload;
  groupKey: string;
  attempt: number;
  jobId: string;
  deduplicationId: string | undefined;
}

/** One delivery that threw, kept for a test to read. */
export interface FailedDelivery {
  groupKey: string;
  attempt: number;
  error: unknown;
}

/**
 * The shared queue with its lag in a test's hands: a send only stages its job, as a send to Redis
 * does, and `drain` delivers what is staged. A delivery that throws keeps its place and its group
 * waits; the next round delivers it again with its attempt counted.
 */
export class SteppedQueue implements EventSourcedQueueProcessor<Payload> {
  readonly failures: FailedDelivery[] = [];
  #definition: EventSourcedQueueDefinition<Payload> | undefined;
  #staged: StagedJob[] = [];
  #sent = 0;

  /** What the runtime's `queueFactory` calls: one runtime has one queue. */
  serve(definition: EventSourcedQueueDefinition<Payload>): this {
    this.#definition = definition;
    return this;
  }

  get stagedCount(): number {
    return this.#staged.length;
  }

  async send(payload: Payload, options?: QueueSendOptions<Payload>): Promise<void> {
    const deduplication: DeduplicationConfig<Payload> | undefined =
      options?.deduplication ?? this.#definition?.deduplication;
    const deduplicationId = deduplication?.makeId(payload);
    const squashed = this.#staged.find(
      (job) => deduplicationId !== undefined && job.deduplicationId === deduplicationId,
    );
    if (squashed) {
      if (deduplication?.replace !== false) squashed.payload = payload;
      return;
    }
    this.#sent += 1;
    this.#staged.push({
      payload,
      groupKey: this.#definition?.groupKey?.(payload) ?? "",
      attempt: 1,
      jobId: `stepped-${this.#sent}`,
      deduplicationId,
    });
  }

  async sendBatch(payloads: Payload[], options?: QueueSendOptions<Payload>): Promise<void> {
    for (const payload of payloads) await this.send(payload, options);
  }

  /**
   * Delivers staged jobs, and the jobs those stage, for `rounds` passes or until none is left.
   * Groups run in any order on a real queue: `newestFirst` starts from the last staged one.
   */
  async drain({
    rounds = 1,
    newestFirst = false,
  }: { rounds?: number; newestFirst?: boolean } = {}): Promise<void> {
    for (let round = 0; round < rounds && this.#staged.length > 0; round += 1) {
      await this.#deliverRound({ newestFirst });
    }
  }

  async close(): Promise<void> {
    this.#staged = [];
  }

  async waitUntilReady(): Promise<void> {}

  async #deliverRound({ newestFirst }: { newestFirst: boolean }): Promise<void> {
    const waiting = new Set<string>();
    for (;;) {
      const job = this.#nextJob({ waiting, newestFirst });
      if (!job) return;
      this.#staged = this.#staged.filter((staged) => staged !== job);
      try {
        await this.#definition?.process(job.payload, { attempt: job.attempt, jobId: job.jobId });
      } catch (error) {
        this.failures.push({ groupKey: job.groupKey, attempt: job.attempt, error });
        waiting.add(job.groupKey);
        this.#staged.unshift({ ...job, attempt: job.attempt + 1 });
      }
    }
  }

  /** A group's oldest job, of the first or the last group holding one that may run. */
  #nextJob({
    waiting,
    newestFirst,
  }: {
    waiting: ReadonlySet<string>;
    newestFirst: boolean;
  }): StagedJob | undefined {
    const ready = this.#staged.filter((job) => !waiting.has(job.groupKey));
    const chosen = newestFirst ? ready.at(-1) : ready[0];
    return ready.find((job) => job.groupKey === chosen?.groupKey);
  }
}
