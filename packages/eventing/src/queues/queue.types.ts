import type {
  ExhaustedOutcome,
  LimitedGroup,
  ListedRun,
  QueueSendResult,
} from "@langwatch/group-queue";

export type { LimitedGroup, ListedRun, QueueSendResult };
import type { SemConvAttributes } from "langwatch/observability";

/**
 * Whether a lane's groups are limited: together they hold at most 80% of a tenant's in-flight cap.
 * `true` is for slow work, such as a command that calls a judge. `"first"` is for the short work
 * it leaves behind, which takes a free slot of the share before more slow work starts.
 */
export type LimitedSlots = boolean | "first";

export interface EventSourcedQueueProcessorOptions {
  concurrency?: number;
  /**
   * Maximum number of groups that can be processed in parallel.
   * Only used by GroupQueueProcessor.
   * @default 100 (or the GLOBAL_QUEUE_CONCURRENCY env var)
   */
  globalConcurrency?: number;
}

/**
 * Configuration for job deduplication.
 * When enabled, jobs with the same deduplication ID will be deduplicated within the TTL window.
 */
export interface DeduplicationConfig<Payload> {
  /**
   * Function to generate deduplication ID from payload.
   * Jobs with the same deduplication ID will be deduplicated within the TTL window.
   */
  makeId: (payload: Payload) => string;
  /**
   * TTL for deduplication in milliseconds.
   * @default 200
   */
  ttlMs?: number;
  /**
   * Whether to extend the TTL when a new job with the same deduplication ID is added.
   * When true, enables Debounce Mode where new jobs replace existing ones and reset the TTL.
   * @default true
   */
  extend?: boolean;
  /**
   * Whether to replace the job data when a new job with the same deduplication ID is added.
   * When true, enables Debounce Mode where the latest job data is used.
   * @default true
   */
  replace?: boolean;
  /** If true, a dedup key survives dispatch and squashes new jobs within its TTL. */
  shouldSurviveDispatch?: boolean;
}

/** Strategy for deduplicating queue jobs: undefined (no dedup), "aggregate", or custom config. */
export type DeduplicationStrategy<Payload> = "aggregate" | DeduplicationConfig<Payload>;

/** Delivery-specific metadata about a queued job attempt. */
export interface JobDelivery {
  attempt: number;
  /** True when this is a continuation of a batched dispatch. */
  isContinuation?: boolean;
  /** The staged job's id, stable across retries and crash redelivery (ADR-080). */
  jobId?: string;
  /** A coalesced batch's staged job ids, one per payload in order. */
  jobIds?: readonly string[];
}

/**
 * Resolves a deduplication strategy to a concrete DeduplicationConfig or undefined.
 */
export function resolveDeduplicationStrategy<Payload>(
  strategy: DeduplicationStrategy<Payload> | undefined,
  createDefaultId: (payload: Payload) => string,
): DeduplicationConfig<Payload> | undefined {
  if (strategy === undefined) {
    return undefined;
  }
  if (strategy === "aggregate") {
    return { makeId: createDefaultId };
  }
  return strategy;
}

export interface EventSourcedQueueDefinition<Payload extends Record<string, unknown>> {
  /**
   * Base name for the queue and job.
   * Queue name will be derived as `{name}` (with braces).
   * Job name will be `name` (without braces).
   */
  name: string;
  /**
   * Domain-specific processor that runs inside the worker.
   */
  process: (payload: Payload, delivery?: JobDelivery) => Promise<void>;

  /**
   * Optional batch processor. When set with `coalesceMaxBatch`, the
   * GroupQueue may fold several queued jobs of the same group into one
   * invocation, in occurredAt order — the first payload is the dispatched job.
   */
  processBatch?: (payloads: Payload[], delivery?: JobDelivery) => Promise<void>;

  /**
   * Optional per-payload resolver for the max same-group jobs to coalesce
   * into one `processBatch` call. Returns 1 (or undefined, the default) to
   * disable coalescing, leaving the per-job path unchanged.
   */
  coalesceMaxBatch?: (payload: Payload) => number | undefined;

  /** Resolver for max byte size of a coalesced batch (see ADR-066). */
  coalesceMaxBytes?: (payload: Payload) => number | undefined;

  /** What a job's group does once the job is spent: block (the default) or dead-letter it. */
  onExhausted?: (payload: Payload) => ExhaustedOutcome;

  /** A job that waits or retries keeps its place: the group's other jobs stay behind it. */
  keepsPlace?: (payload: Payload) => boolean;
  /** The groups that share part of a tenant's slots. */
  limitedGroups?: () => readonly LimitedGroup[];

  /**
   * Optional options for the queue processor.
   */
  options?: EventSourcedQueueProcessorOptions;

  /**
   * Optional delay in milliseconds before processing the job.
   */
  delay?: number;

  /**
   * Optional deduplication configuration.
   * When set, jobs with the same deduplication ID will be deduplicated within the TTL window.
   */
  deduplication?: DeduplicationConfig<Payload>;

  /**
   * Optional function to extract span attributes from the payload.
   * These attributes will be merged with common attributes like queue.name, queue.job_name, etc.
   */
  spanAttributes?: (payload: Payload) => SemConvAttributes;

  /** Function to extract a group key for sequential FIFO processing of same-group jobs. */
  groupKey?: (payload: Payload) => string;

  /**
   * Optional function to extract a stable score (timestamp) from the payload.
   * Used by GroupQueue to ensure global ordering across nodes.
   */
  score?: (payload: Payload) => number;
}

/**
 * Options for per-send overrides of queue behavior.
 * Allows individual send calls to override the queue-level delay and deduplication.
 */
export interface QueueSendOptions<Payload> {
  delay?: number;
  deduplication?: DeduplicationConfig<Payload>;
  /** Owed work for data already held, such as an erasure refold: the backlog bound skips it. */
  exemptFromBacklogBound?: boolean;
}

export interface EventSourcedQueueProcessor<Payload extends Record<string, unknown>> {
  send: (payload: Payload, options?: QueueSendOptions<Payload>) => Promise<void>;
  sendBatch: (payloads: Payload[], options?: QueueSendOptions<Payload>) => Promise<void>;
  /**
   * Stages each payload as `send` would (its own score, dedup and audit) in bounded batches;
   * one answer per payload, in order. Absent, {@link sendEach} sends them one at a time.
   */
  sendEach?: (
    payloads: Payload[],
    options?: QueueSendOptions<Payload>,
  ) => Promise<QueueSendResult[]>;
  /**
   * Gracefully closes the queue processor, waiting for in-flight jobs to complete.
   * Should be called during application shutdown.
   */
  close: () => Promise<void>;
  /**
   * Waits until the queue processor is ready to accept jobs.
   * For groupQueue, this waits for the worker to connect to Redis.
   * For memory queues, this resolves immediately.
   */
  waitUntilReady: () => Promise<void>;
  /** Begins consuming. A queue with no consumer of its own leaves this out. */
  start?: () => void;
  /** Claims no new job, jobs already claimed running to completion. Idempotent. */
  pause?: () => void;
  /** Claims again after `pause`. Idempotent. */
  resume?: () => void;
  /** Migration-preflight only: prove its allow-listed groups have settled. */
  waitUntilPreflightIdle?: () => Promise<void>;
  /** Migration-preflight only: register every group an aggregate may reach. */
  registerPreflightGroups?: (
    resolveGroupIds: () => readonly (string | undefined)[],
  ) => Promise<void>;
  /** Runs `work` with its jobs on a list of its own, ahead of any backlog, and waits for them. */
  runListedWork?: <Result>(input: ListedWork<Result>) => Promise<Result>;
}

/** Work whose queue jobs run ahead of any backlog, and how long to wait for them. */
export type ListedWork<Result> = Readonly<{
  name: string;
  timeoutMs: number;
  /** For jobs that wait and come back: only fewer jobs or groups left than ever is progress. */
  mustShrink?: boolean;
  /** `list` is absent where no queue runs the work: nothing then paces it. */
  work: (list?: ListedRun) => Promise<Result>;
}>;

/**
 * Each payload through the processor's `sendEach`, or one `send` at a time where it has none.
 * A send that throws there is `unknown`: it may have staged before failing.
 */
export async function sendEach<Payload extends Record<string, unknown>>({
  processor,
  payloads,
  options,
}: {
  processor: EventSourcedQueueProcessor<Payload>;
  payloads: Payload[];
  options?: QueueSendOptions<Payload>;
}): Promise<QueueSendResult[]> {
  if (processor.sendEach) return processor.sendEach(payloads, options);
  const results: QueueSendResult[] = [];
  for (const payload of payloads) {
    try {
      await processor.send(payload, options);
      results.push({ status: "staged" });
    } catch (error) {
      results.push({ status: "unknown", error });
    }
  }
  return results;
}
