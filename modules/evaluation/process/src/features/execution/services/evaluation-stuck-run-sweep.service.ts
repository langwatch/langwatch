import { createLogger } from "@langwatch/observability";

import type { EvaluationStuckRunRepository } from "../../../repositories/evaluation-stuck-run.repository.ts";
import {
  STUCK_RUN_AFTER_MS,
  STUCK_RUN_LOOKBACK_MS,
  STUCK_RUN_REASON,
  STUCK_RUN_SWEEP_LIMIT,
} from "../../../rules/evaluation-stuck-run.rules.ts";
import type { EvaluationCommandDispatcherService } from "../../../services/evaluation-command-dispatcher.service.ts";
import type { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";

const logger = createLogger("langwatch:evaluation:stuck-run-sweep");

/**
 * Ends every run left unfinished past {@link STUCK_RUN_AFTER_MS} as an error that names why.
 * Each completion is keyed by its run, so two sweeps never end a run twice.
 * Spec: modules/evaluation/specs/evaluation-stuck-run-sweep.feature
 */
export class EvaluationStuckRunSweepService {
  static create(deps: {
    stuckRuns: EvaluationStuckRunRepository;
    commands: Pick<EvaluationCommandDispatcherService, "completeEvaluation">;
    erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
  }): EvaluationStuckRunSweepService {
    return new EvaluationStuckRunSweepService(deps);
  }

  private constructor(
    private readonly deps: {
      stuckRuns: EvaluationStuckRunRepository;
      commands: Pick<EvaluationCommandDispatcherService, "completeEvaluation">;
      erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
    },
  ) {}

  /** Answers how many runs it ended; throws when any could not be, so the outbox retries. */
  async sweep({ nowMs }: { nowMs: number }): Promise<number> {
    const found = await this.deps.stuckRuns.findStuck({
      updatedAfterMs: nowMs - STUCK_RUN_LOOKBACK_MS,
      updatedBeforeMs: nowMs - STUCK_RUN_AFTER_MS,
      limit: STUCK_RUN_SWEEP_LIMIT,
    });
    // A run of a trace deleted forever is never written again, not even as an error.
    const stuck = await this.deps.erasedTraces.withoutErased(found, (run) => run);
    const sent = await Promise.allSettled(
      stuck.map((run) =>
        this.deps.commands.completeEvaluation({
          tenantId: run.tenantId,
          evaluationId: run.evaluationId,
          status: "error",
          error: STUCK_RUN_REASON,
          details: STUCK_RUN_REASON,
          occurredAt: nowMs,
        }),
      ),
    );
    const failed = sent.filter((outcome) => outcome.status === "rejected").length;
    if (stuck.length > 0) {
      logger.warn(
        { ended: stuck.length - failed, failed },
        "Ended evaluation runs that stopped making progress",
      );
    }
    if (failed > 0) {
      throw new Error(`The stuck-run sweep could not end ${failed} of ${stuck.length} runs`);
    }
    return stuck.length;
  }
}
