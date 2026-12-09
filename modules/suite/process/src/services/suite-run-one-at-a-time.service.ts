import { LimitExceededError } from "@langwatch/enterprise-licensing-contract";
import { type IntentContext, isOutboxRetryRefused } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { type ScenarioApi, ScenarioRunStatus } from "@langwatch/scenario-contract";
import type { SuiteRunQueuedRun } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";

import type { SuiteRunCommands } from "../app/suite.app.ts";
import {
  type CloseSuiteRunItemIntent,
  SUITE_RUN_QUEUE_ATTEMPTS,
} from "../eventing/suite-run-one-at-a-time.process.ts";
import { CAP_REFUSED_RUN_ERROR } from "./suite-execution.service.ts";

const logger = createLogger("langwatch:suite-run:one-at-a-time");

const QUEUE_FAILED_RUN_ERROR = "The run could not be queued.";
const CANCELLED_BEFORE_START_ERROR = "The suite run was cancelled before this run started.";

/**
 * Queues each run a one-at-a-time suite run's manager sends, or closes it so the next one goes:
 * never neither, since the next run waits on it.
 * @see modules/suite/specs/suite-run-one-at-a-time.feature
 */
export class SuiteRunOneAtATimeService {
  static create(deps: {
    scenarios: Pick<ScenarioApi, "queueSimulationRun">;
    runItems: Pick<SuiteRunCommands, "completeSuiteRunItem">;
  }): SuiteRunOneAtATimeService {
    return new SuiteRunOneAtATimeService(deps);
  }

  private constructor(
    private readonly deps: {
      scenarios: Pick<ScenarioApi, "queueSimulationRun">;
      runItems: Pick<SuiteRunCommands, "completeSuiteRunItem">;
    },
  ) {}

  /**
   * Queues one run. The run cap refusing it, a refusal that fails the same way on every attempt
   * (an agent gone offline), or the last attempt failing, closes it as an error so the next run
   * still goes; an earlier failure is retried.
   */
  readonly queueRun = async (
    run: SuiteRunQueuedRun,
    context: Pick<IntentContext, "attempt">,
  ): Promise<void> => {
    try {
      await this.deps.scenarios.queueSimulationRun({
        ...run,
        name: run.name,
        note: run.note,
        scenarioVersion: run.scenarioVersion,
      });
    } catch (error) {
      const refusedByCap = error instanceof LimitExceededError;
      const final = context.attempt >= SUITE_RUN_QUEUE_ATTEMPTS || isOutboxRetryRefused(error);
      if (!refusedByCap && !final) throw error;
      logger.error(
        { batchRunId: run.batchRunId, scenarioRunId: run.scenarioRunId, error },
        "Could not queue a run of a suite run going one at a time; closed it so the next one goes",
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

  private close(input: CloseSuiteRunItemIntent & { status: string; error: string }): Promise<void> {
    return this.deps.runItems.completeSuiteRunItem({
      ...input,
      notQueued: true,
      occurredAt: nowInstant().epochMilliseconds,
    });
  }
}
