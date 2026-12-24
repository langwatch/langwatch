import type {
  CancelScenarioBatchInput,
  ScenarioApi,
  ScenarioCancelBatchRunResult,
} from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";

import type { SuiteRunItemCommandsService } from "./suite-run-item-commands.service.ts";

/**
 * Stops a suite run. The runs in flight are the scenario owner's to cancel; the runs a capped
 * suite run holds back are not in its store yet, so the suite run is told itself.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
export class SuiteRunCancellationService {
  static create(deps: {
    scenarios: Pick<ScenarioApi, "cancelBatchRun">;
    runItems: Pick<SuiteRunItemCommandsService, "cancelSuiteRun">;
  }): SuiteRunCancellationService {
    return new SuiteRunCancellationService(deps);
  }

  private constructor(
    private readonly deps: {
      scenarios: Pick<ScenarioApi, "cancelBatchRun">;
      runItems: Pick<SuiteRunItemCommandsService, "cancelSuiteRun">;
    },
  ) {}

  /** The suite run is told first, so the window in which it can still queue a run is shortest. */
  async cancel(input: CancelScenarioBatchInput): Promise<ScenarioCancelBatchRunResult> {
    await this.deps.runItems.cancelSuiteRun({
      tenantId: input.projectId,
      batchRunId: input.batchRunId,
      occurredAt: nowInstant().epochMilliseconds,
    });
    return this.deps.scenarios.cancelBatchRun(input);
  }
}
