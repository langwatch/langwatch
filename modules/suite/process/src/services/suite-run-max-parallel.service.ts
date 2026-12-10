import { LimitExceededError } from "@langwatch/enterprise-licensing-contract";
import { type IntentContext, isOutboxRetryRefused } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  type ScenarioApi,
  ScenarioBatchStoppedError,
  ScenarioRunStatus,
} from "@langwatch/scenario-contract";
import type { SuiteRunHeldBackRun, SuiteRunQueuedRun } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";

import type { SuiteRunCommands } from "../app/suite.app.ts";
import {
  type CloseSuiteRunItemIntent,
  SUITE_RUN_QUEUE_ATTEMPTS,
} from "../eventing/suite-run-max-parallel.process.ts";
import { CAP_REFUSED_RUN_ERROR } from "./suite-execution.service.ts";

const logger = createLogger("langwatch:suite-run:max-parallel");

const QUEUE_FAILED_RUN_ERROR = "The run could not be queued.";
const CANCELLED_BEFORE_START_ERROR = "The suite run was cancelled before this run started.";

/**
 * Read-only: one suite run's held-back runs as its fold last stored them. The stop's mark is
 * written by the fold, from the suite run's cancel-requested event.
 */
export type SuiteRunHeldBackReader = {
  findHeldBackRuns(input: { tenantId: string; batchRunId: string }): Promise<SuiteRunHeldBackRun[]>;
};

type SuiteRunMaxParallelDeps = {
  scenarios: Pick<ScenarioApi, "queueSimulationRun">;
  runItems: Pick<SuiteRunCommands, "completeSuiteRunItem">;
  /** Read at delivery, for a stop that landed after the run was sent. */
  heldBack: SuiteRunHeldBackReader;
};

/**
 * Queues each run a capped suite run's manager sends, or closes it so the next one goes: never
 * neither, since the next run waits on its slot.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
export class SuiteRunMaxParallelService {
  static create(deps: SuiteRunMaxParallelDeps): SuiteRunMaxParallelService {
    return new SuiteRunMaxParallelService(deps);
  }

  private constructor(private readonly deps: SuiteRunMaxParallelDeps) {}

  /**
   * Queues one run. The run cap refusing it, a refusal that fails the same way on every attempt
   * (an agent gone offline), or the last attempt failing, closes it as an error so the next run
   * still goes; an earlier failure is retried.
   */
  readonly queueRun = async (
    run: SuiteRunQueuedRun,
    context: Pick<IntentContext, "attempt">,
  ): Promise<void> => {
    // A sent run waits in the outbox; a stop meanwhile closes it here, or it would still start.
    if (await this.wasStoppedBeforeQueueing(run)) {
      await this.closeRun({
        tenantId: run.projectId,
        batchRunId: run.batchRunId,
        scenarioRunId: run.scenarioRunId,
        scenarioId: run.scenarioId,
      });
      return;
    }
    try {
      await this.deps.scenarios.queueSimulationRun({
        ...run,
        name: run.name,
        note: run.note,
        scenarioVersion: run.scenarioVersion,
      });
    } catch (error) {
      // The stop reached the scenario owner first: the run never queued, so it closes cancelled.
      if (error instanceof ScenarioBatchStoppedError) {
        await this.closeRun({
          tenantId: run.projectId,
          batchRunId: run.batchRunId,
          scenarioRunId: run.scenarioRunId,
          scenarioId: run.scenarioId,
        });
        return;
      }
      const refusedByCap = error instanceof LimitExceededError;
      const final = context.attempt >= SUITE_RUN_QUEUE_ATTEMPTS || isOutboxRetryRefused(error);
      if (!refusedByCap && !final) throw error;
      logger.error(
        { batchRunId: run.batchRunId, scenarioRunId: run.scenarioRunId, error },
        "Could not queue a run of a capped suite run; closed it so the next one goes",
      );
      await this.close({
        tenantId: run.projectId,
        batchRunId: run.batchRunId,
        scenarioRunId: run.scenarioRunId,
        scenarioId: run.scenarioId,
        status: ScenarioRunStatus.ERROR,
        error: refusedByCap ? CAP_REFUSED_RUN_ERROR : QUEUE_FAILED_RUN_ERROR,
      });
    }
  };

  /** Closes a run the suite run will not queue because an earlier one was cancelled. */
  readonly closeRun = async (item: CloseSuiteRunItemIntent): Promise<void> => {
    await this.close({
      ...item,
      status: ScenarioRunStatus.CANCELLED,
      error: CANCELLED_BEFORE_START_ERROR,
    });
  };

  private async wasStoppedBeforeQueueing(run: SuiteRunQueuedRun): Promise<boolean> {
    const heldBack = await this.deps.heldBack.findHeldBackRuns({
      tenantId: run.projectId,
      batchRunId: run.batchRunId,
    });
    return heldBack.some(
      (held) => held.scenarioRunId === run.scenarioRunId && held.closedStatus !== undefined,
    );
  }

  private close(input: CloseSuiteRunItemIntent & { status: string; error: string }): Promise<void> {
    return this.deps.runItems.completeSuiteRunItem({
      ...input,
      notQueued: true,
      occurredAt: nowInstant().epochMilliseconds,
    });
  }
}
