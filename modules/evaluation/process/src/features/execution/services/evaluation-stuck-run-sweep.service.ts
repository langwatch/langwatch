import { createLogger } from "@langwatch/observability";

import type {
  EvaluationStuckRunRepository,
  StuckEvaluationRun,
  StuckRunCursor,
} from "../../../repositories/evaluation-stuck-run.repository.ts";
import {
  STUCK_RUN_AFTER_MS,
  STUCK_RUN_LOOKBACK_MS,
  STUCK_RUN_REASON,
  STUCK_RUN_SWEEP_LIMIT,
  STUCK_RUN_SWEEP_PAGES,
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

  /**
   * Where this worker's last sweep stopped when only skipped runs held it back. Kept in memory
   * only: erasure deletes those runs' rows, so the prefix is short-lived and a restart costs one
   * pass over it.
   */
  private resumeAfter: StuckRunCursor | undefined;

  /**
   * Stuck runs, oldest change first, without those of a trace deleted forever (never written
   * again, not even as an error). Pages past such runs, and the next sweep resumes where this
   * one stopped, so any number of them cannot hold back the rest.
   */
  private async findEndable({ nowMs }: { nowMs: number }): Promise<StuckEvaluationRun[]> {
    const endable = new Map<string, StuckEvaluationRun>();
    const updatedAfterMs = nowMs - STUCK_RUN_LOOKBACK_MS;
    let after = this.resumeAfter;
    let everyPlacementRead = true;
    this.resumeAfter = undefined;
    for (let page = 0; page < STUCK_RUN_SWEEP_PAGES; page++) {
      const { runs: found, everyPlacementRead: pageRead } = await this.deps.stuckRuns.findStuck({
        updatedAfterMs,
        updatedBeforeMs: nowMs - STUCK_RUN_AFTER_MS,
        ...(after === undefined ? {} : { after }),
        limit: STUCK_RUN_SWEEP_LIMIT,
      });
      for (const run of await this.deps.erasedTraces.withoutErased(found, (one) => one)) {
        endable.set(`${run.tenantId}\u0000${run.evaluationId}`, run);
      }
      after = found.at(-1);
      everyPlacementRead &&= pageRead;
      if (found.length < STUCK_RUN_SWEEP_LIMIT || endable.size >= STUCK_RUN_SWEEP_LIMIT) {
        return [...endable.values()].slice(0, STUCK_RUN_SWEEP_LIMIT);
      }
    }
    // A placement that did not answer was not read past, so the next sweep starts over for it.
    this.resumeAfter = everyPlacementRead ? after : undefined;
    return [...endable.values()];
  }

  /** Answers how many runs it ended; throws when any could not be, so the outbox retries. */
  async sweep({ nowMs }: { nowMs: number }): Promise<number> {
    const stuck = await this.findEndable({ nowMs });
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
      this.resumeAfter = undefined;
      throw new Error(`The stuck-run sweep could not end ${failed} of ${stuck.length} runs`);
    }
    return stuck.length;
  }
}
