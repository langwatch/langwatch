import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchEnqueueOutcome,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  DEPENDENT_SLOT_MEMORY_MS,
  MICROBATCH_MAX_QUEUED,
  microbatchSlotOf,
  queuedTraceOf,
} from "../../../rules/evaluation-microbatch.rules.ts";

const logger = createLogger("langwatch:evaluation:microbatch-queue");

type EvaluationMicrobatchQueueDeps = Readonly<{
  queue: Pick<EvaluationMicrobatchQueueRepository, "enqueue">;
  now?: () => number;
}>;

/**
 * Queues an arriving run's trace for its monitor's next micro-batch tick. ADR-246.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 */
export class EvaluationMicrobatchQueueService {
  static create(deps: EvaluationMicrobatchQueueDeps): EvaluationMicrobatchQueueService {
    return new EvaluationMicrobatchQueueService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchQueueDeps) {}

  /** Whether the queue holds the trace afterwards; `full` means nobody owns it. */
  async enqueue(data: ExecuteEvaluationCommandData): Promise<MicrobatchEnqueueOutcome> {
    const outcome = await this.deps.queue.enqueue({
      projectId: data.tenantId,
      monitorId: data.evaluatorId,
      slot: microbatchSlotOf(data),
      entry: queuedTraceOf(data),
      now: (this.deps.now ?? Date.now)(),
      maxQueued: MICROBATCH_MAX_QUEUED,
      // A dependent run is judged once: a result retried after its run drained queues nothing.
      ...(data.dependency ? { rememberMs: DEPENDENT_SLOT_MEMORY_MS } : {}),
    });
    if (outcome === "full") {
      logger.warn(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId },
        "The online evaluation's micro-batch queue is full; the trace is not queued",
      );
    }
    return outcome;
  }
}
