import type { TriggerQuerySubject } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";

import type { AutomationMicrobatchQueueRepository } from "../../../repositories/automation-microbatch-queue.repository.ts";
import {
  TRIGGER_MICROBATCH_MAX_QUEUED,
  triggerMicrobatchSlotOf,
} from "../../../rules/automation-microbatch.rules.ts";

const logger = createLogger("langwatch:automation:microbatch-queue");

type AutomationMicrobatchQueueDeps = Readonly<{
  queue: Pick<AutomationMicrobatchQueueRepository, "enqueue">;
  now?: () => number;
}>;

/**
 * Queues a settled trace, or a landed result, for the project's next micro-batch tick. The
 * subscribers call it only when a trigger of the project matches on the micro-batch.
 * @see modules/automation/specs/trigger-query-microbatch.feature
 */
export class AutomationMicrobatchQueueService {
  static create(deps: AutomationMicrobatchQueueDeps): AutomationMicrobatchQueueService {
    return new AutomationMicrobatchQueueService(deps);
  }

  private constructor(private readonly deps: AutomationMicrobatchQueueDeps) {}

  async append(input: {
    projectId: string;
    subject: TriggerQuerySubject;
    traceId: string;
    evaluationId: string | null;
    occurredAt: number;
  }): Promise<void> {
    const { projectId, subject, traceId, evaluationId, occurredAt } = input;
    const entry = { traceId, evaluationId, occurredAt, ticks: 0 };
    const outcome = await this.deps.queue.enqueue({
      projectId,
      subject,
      slot: triggerMicrobatchSlotOf({ subject, entry }),
      entry,
      now: (this.deps.now ?? Date.now)(),
      maxQueued: TRIGGER_MICROBATCH_MAX_QUEUED,
    });
    if (outcome === "full") {
      logger.warn(
        { projectId, subject, traceId, evaluationId },
        "The project's trigger micro-batch queue is full; the id is not queued",
      );
    }
  }
}

/** What a subscriber needs to queue an id. */
export type AutomationMicrobatchQueue = Pick<AutomationMicrobatchQueueService, "append">;
