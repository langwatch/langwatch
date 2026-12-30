import { createLogger, type Logger } from "@langwatch/observability";
import {
  isRunNotScored,
  type ScenarioExecutionResult,
  type ScenarioExecutionService,
} from "@langwatch/scenario-contract";

import {
  RedTeamReportWriterService,
  type RedTeamReportRecord,
} from "../features/red-team/services/red-team-report-writer.service.ts";
import { capRunHooks, hasHookResults } from "../rules/scenario-run-hooks.rules.ts";
import type { ExecutionJobData } from "./scenario-execution-pool.service.ts";

const logger = createLogger("langwatch:scenarios:processor");

/** A finished run's job, what its child reported, and the job's logger when it has one. */
export type RunRecordInput = {
  jobData: ExecutionJobData;
  result: ScenarioExecutionResult;
  jobLogger?: Logger;
};

/**
 * Writes what a worker's finished run reported onto the run: its hook results, the agent
 * instance that served it, its red team report and whether it was cut at the call limit.
 */
export class ScenarioRunRecordsService {
  static create(deps: { runs: ScenarioExecutionService }): ScenarioRunRecordsService {
    return new ScenarioRunRecordsService(deps);
  }

  private constructor(private readonly deps: { runs: ScenarioExecutionService }) {}

  /**
   * Records the setup and teardown results the child reported, on a passing and a failing run
   * alike. A run without hooks records nothing, and a record that cannot be written never fails
   * the job.
   */
  async recordHooks(input: RunRecordInput): Promise<void> {
    const { projectId, scenarioRunId, scenarioId, batchRunId, setId } = input.jobData;
    if (!hasHookResults(input.result.hooks)) return;
    try {
      await this.deps.runs.recordHooks({
        projectId,
        scenarioRunId,
        hooks: capRunHooks(input.result.hooks),
        scenarioId,
        batchRunId,
        scenarioSetId: setId,
      });
    } catch (error) {
      const runLogger = input.jobLogger ?? logger;
      // The run already finished without a verdict, but no reader can tell why without this record.
      if (isRunNotScored(input.result.hooks)) {
        runLogger.error(
          { err: error, scenarioRunId },
          "Could not record a failed setup: the unscored run reads as an ERROR",
        );
        return;
      }
      runLogger.warn(
        { err: error, scenarioRunId },
        "Could not record the run's setup and teardown results",
      );
    }
  }

  /**
   * What a job that ran to the end records: the connected agent instance the child named, and
   * whether the call was cut at the maximum duration. Each is independent; only a red team break
   * that cannot be written at all fails the job, after the other records were tried.
   */
  async recordSucceeded(input: RunRecordInput): Promise<void> {
    const { projectId, scenarioRunId } = input.jobData;
    const jobLogger = input.jobLogger ?? logger;
    const agentInstance = input.result.agentInstance;
    if (agentInstance) {
      try {
        await this.deps.runs.recordAgentInstance({
          projectId,
          scenarioRunId,
          agentInstance,
        });
      } catch (error) {
        jobLogger.warn(
          { err: error, scenarioRunId },
          "Could not record the agent instance that served the run",
        );
      }
    }

    let redTeamReport: RedTeamReportRecord = { outcome: "recorded" };
    if (input.result.redTeam) {
      redTeamReport = await RedTeamReportWriterService.create(this.deps.runs).record({
        projectId,
        scenarioRunId,
        report: input.result.redTeam,
        jobLogger,
      });
    }

    if (input.result.isCutAtLimit) {
      try {
        await this.deps.runs.recordCutAtLimit({ projectId, scenarioRunId });
      } catch (error) {
        jobLogger.warn(
          { err: error, scenarioRunId },
          "Could not record that the run was cut at the call limit",
        );
      }
    }
    if (redTeamReport.outcome === "break_not_recorded") throw redTeamReport.error;
  }
}
