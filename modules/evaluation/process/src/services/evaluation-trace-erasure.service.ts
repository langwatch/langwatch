import { createLogger } from "@langwatch/observability";
import {
  isErasureRetried,
  isMarkedForOwner,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
  type TraceRowsErasedEventData,
  type TraceRowsEraseFailedEventData,
} from "@langwatch/trace-contract";

import type { EvaluationDailyCheckRepository } from "../repositories/evaluation-daily-check.repository.ts";
import type { EvaluationInputRepository } from "../repositories/evaluation-input.repository.ts";
import type {
  EvaluationRunRepository,
  TraceRunsErasure,
} from "../repositories/evaluation.repository.ts";
import { offloadedInputKeysOf } from "../rules/evaluation-input-object.rules.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const EVALUATION_ERASURE_OWNER = "evaluation";

const logger = createLogger("langwatch:evaluation:trace-erasure");

type EvaluationTraceErasureServiceDeps = {
  runs: Pick<EvaluationRunRepository, "eraseTraces" | "findInputObjectsOnlyOfTraces">;
  inputs: Pick<EvaluationInputRepository, "remove">;
  /** The answers of results judged again, which name the trace (ADR-283). */
  audits: Pick<EvaluationDailyCheckRepository, "deleteAuditResultsOfTraces">;
  /** Records `lw.evaluation.trace_rows_erased` on evaluation's own lifecycle pipeline. */
  record: (fact: TraceRowsErasedEventData) => Promise<void>;
  /** Records `lw.evaluation.trace_rows_erase_failed` once the retries ran out. */
  recordFailed: (fact: TraceRowsEraseFailedEventData) => Promise<void>;
};

/**
 * Evaluation's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it
 * removes the offloaded inputs only those traces' runs name, then the runs, then records the fact
 * trace folds. Throws to be retried; the last delivery records the failure instead.
 */
export class EvaluationTraceErasureService {
  private constructor(private readonly deps: EvaluationTraceErasureServiceDeps) {}

  static create(deps: EvaluationTraceErasureServiceDeps): EvaluationTraceErasureService {
    return new EvaluationTraceErasureService(deps);
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    markedEventId: string;
    deliveryAttempt?: number | undefined;
  }): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: EVALUATION_ERASURE_OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    try {
      await this.eraseTraces({ tenantId: projectId, traceIds });
    } catch (error) {
      if (isErasureRetried({ error, deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing evaluation's rows of a marked chunk; the request reads failed",
      );
      await this.deps.recordFailed({
        requestId,
        organizationId,
        projectId,
        chunkIndex: chunk.index,
        traceIds,
        markedEventId,
        reason: traceErasureFailureReason(error),
      });
      return;
    }
    await this.deps.record({
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  /**
   * The objects first: once the runs are gone, nothing names them for a retry to find.
   * `evaluationIds` adds runs written just now, which a replica may not read back yet.
   */
  async eraseTraces({ tenantId, traceIds, evaluationIds }: TraceRunsErasure): Promise<void> {
    const objects = await this.deps.runs.findInputObjectsOnlyOfTraces({ tenantId, traceIds });
    for (const object of objects) {
      for (const key of offloadedInputKeysOf({ tenantId, ...object })) {
        await this.deps.inputs.remove({ tenantId, key });
      }
    }
    await this.deps.runs.eraseTraces({ tenantId, traceIds, evaluationIds });
    // Last, so the runs are gone also while the database that keeps these answers is down.
    await this.deps.audits.deleteAuditResultsOfTraces({ projectId: tenantId, traceIds });
  }
}
