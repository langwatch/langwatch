import { createLogger, type Logger } from "@langwatch/observability";
import { createContextFromJobData, runWithContext } from "@langwatch/observability/context";
import {
  isRunNotScored,
  type ScenarioExecutionPrefetchResult,
  type ScenarioExecutionService,
  type ScenarioExecutionResult,
} from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";

import {
  type CancellationSubscriber,
  type ScenarioExecutionRunner,
  type ScenarioProcessorServiceMetrics,
  type ScenarioChildBootstrap,
  type ScenarioChildExecutionSession,
} from "../app/scenario.app.ts";
import type { ScenarioBatchStopReader } from "../repositories/scenario-batch-stop.repository.ts";
import { redTeamRunEnvironment } from "../rules/red-team-job.rules.ts";
import { isCustomerActionablePrefetchFailure } from "../rules/scenario-prefetch-failure.rules.ts";
import { scenarioRunFailureFacts } from "../rules/scenario-run-failure-log.rules.ts";
import { hookCallsEnvironment } from "../rules/scenario-run-hooks.rules.ts";
import type {
  ExecutionJobData,
  ScenarioExecutionPoolService,
} from "./scenario-execution-pool.service.ts";
import {
  BATCH_STOPPED_RUN_ERROR,
  ScenarioRunCancelCloserService,
} from "./scenario-run-cancel-closer.service.ts";
import { type RunRecordInput, ScenarioRunRecordsService } from "./scenario-run-records.service.ts";

const logger = createLogger("langwatch:scenarios:processor");

export class ScenarioProcessorService implements ScenarioExecutionRunner {
  static create(options: {
    execution: ScenarioExecutionService;
    pool: ScenarioExecutionPoolService;
    cancellations: CancellationSubscriber;
    childProcesses: ScenarioChildBootstrap;
    metrics: ScenarioProcessorServiceMetrics;
    batchStops: ScenarioBatchStopReader;
  }): ScenarioProcessorService {
    return new ScenarioProcessorService(options);
  }

  private constructor(
    private readonly options: {
      execution: ScenarioExecutionService;
      pool: ScenarioExecutionPoolService;
      cancellations: CancellationSubscriber;
      childProcesses: ScenarioChildBootstrap;
      metrics: ScenarioProcessorServiceMetrics;
      /** Read before the child starts and again before it runs. */
      batchStops: ScenarioBatchStopReader;
    },
  ) {
    this.cancelled = ScenarioRunCancelCloserService.create({
      batchStops: options.batchStops,
      runs: options.execution,
    });
    this.records = ScenarioRunRecordsService.create({ runs: options.execution });
  }

  private readonly cancelled: ScenarioRunCancelCloserService;
  private readonly records: ScenarioRunRecordsService;

  /**
   * A prefetch refusal the customer's own configuration caused is logged below
   * error, naming the reason; anything else stays at error, where a real fault
   * belongs. Static so the classification can be exercised on its own.
   */
  static logPrefetchFailure({
    jobLogger,
    prefetchResult,
  }: {
    jobLogger: Pick<Logger, "warn" | "error">;
    prefetchResult: Extract<ScenarioExecutionPrefetchResult, { success: false }>;
  }): void {
    const customerActionable = isCustomerActionablePrefetchFailure(prefetchResult.reason);
    jobLogger[customerActionable ? "warn" : "error"](
      {
        ...scenarioRunFailureFacts({ error: prefetchResult.error }),
        reason: prefetchResult.reason,
        phase: "prefetch",
      },
      customerActionable
        ? "Scenario prefetch blocked by project configuration; failing the run with its remediation message"
        : "Failed to prefetch scenario data",
    );
  }

  async start(): Promise<{ close: () => Promise<void> }> {
    this.options.pool.connect(this);
    const unsubscribe = await this.options.cancellations.subscribe((message) => {
      if (this.options.pool.stop(message.scenarioRunId)) {
        logger.info(
          { scenarioRunId: message.scenarioRunId },
          "Stopping child process via cancellation broadcast",
        );
      }

      this.options.pool.markCancelled(message.scenarioRunId);
    });

    return {
      close: async () => {
        await this.drain();
        await unsubscribe().catch((error: unknown) => {
          logger.warn({ error }, "Error closing cancellation subscriber");
        });
      },
    };
  }

  async execute(jobData: ExecutionJobData): Promise<void> {
    const requestContext = createContextFromJobData({
      projectId: jobData.projectId,
    });

    await runWithContext(requestContext, async () => {
      try {
        await this.executeInContext(jobData);
      } catch (error) {
        await this.finishThrownRun({ jobData, error });

        throw error;
      }
    });
  }

  /** A run whose execution threw still ends terminal, as `drain` ends one: no reader waits. */
  private async finishThrownRun({
    jobData,
    error,
  }: {
    jobData: ExecutionJobData;
    error: unknown;
  }): Promise<void> {
    this.options.metrics.failed();
    try {
      if (this.options.pool.wasCancelled(jobData.scenarioRunId)) {
        await this.cancelled.close(jobData, void 0);

        return;
      }

      await this.handleFailed({
        jobData,
        error: error instanceof Error ? error.message : String(error),
      });
    } catch (finishError) {
      logger.error(
        { error: finishError, scenarioRunId: jobData.scenarioRunId },
        "Failed to finish a Scenario run whose execution threw",
      );
    }
  }

  skipCancelled(jobData: ExecutionJobData): void {
    logger.info(
      { scenarioRunId: jobData.scenarioRunId },
      "Dispatching terminal event for skipped cancelled run",
    );
    void this.cancelled
      .close(jobData, "Cancelled before execution started")
      .catch((error: unknown) => {
        logger.error(
          { error, scenarioRunId: jobData.scenarioRunId },
          "Failed to finish skipped cancelled run",
        );
      });
  }

  async drain(): Promise<void> {
    const inFlight = this.options.pool.inFlightJobs;
    if (inFlight.length > 0) {
      logger.info(
        { count: inFlight.length },
        "Emitting terminal events for in-flight Scenario runs",
      );
      await Promise.all(
        inFlight.map(async (jobData) => {
          try {
            if (this.options.pool.wasCancelled(jobData.scenarioRunId)) {
              await this.cancelled.close(jobData, "Cancelled before execution started");

              return;
            }

            await this.handleFailed({
              jobData,
              error: "Worker restarting — scenario run terminated before completion",
            });
          } catch (error) {
            logger.warn(
              { error, scenarioRunId: jobData.scenarioRunId },
              "Failed to finish in-flight Scenario run",
            );
          }
        }),
      );
    }

    this.options.pool.drain();
  }

  async handleFailed({
    jobData,
    error,
    notScored = false,
  }: {
    jobData: ExecutionJobData;
    error: string | undefined;
    /** The run's setup failed: it finishes without a verdict (ADR-180). */
    notScored?: boolean;
  }): Promise<void> {
    await this.options.execution.finishUnsuccessfulRun({
      projectId: jobData.projectId,
      scenarioId: jobData.scenarioId,
      setId: jobData.setId,
      batchRunId: jobData.batchRunId,
      scenarioRunId: jobData.scenarioRunId,
      error,
      target: jobData.target,
      ...(notScored ? { notScored: true } : {}),
    });
  }

  private async executeInContext(jobData: ExecutionJobData): Promise<void> {
    const startedAt = nowInstant().epochMilliseconds;
    const jobLogger = logger.child({
      scenarioId: jobData.scenarioId,
      projectId: jobData.projectId,
      batchRunId: jobData.batchRunId,
      setId: jobData.setId,
      scenarioRunId: jobData.scenarioRunId,
    });
    this.options.metrics.started();
    jobLogger.info("Processing scenario job");

    if (await this.cancelled.wasBatchStopped(jobData)) {
      jobLogger.info("Batch run was stopped; closing the run as cancelled without starting it");
      await this.cancelled.close(jobData, BATCH_STOPPED_RUN_ERROR);

      return;
    }

    const prepared = await this.prepareRun({ jobData, jobLogger });
    if (!prepared) {
      return;
    }

    const { prefetch } = prepared;
    let { childSession, childStartedAt } = prepared;

    if (!childSession) {
      childStartedAt = nowInstant().epochMilliseconds;
      childSession = await this.options.childProcesses.start({
        jobData,
        environment: {
          labels: prefetch.data.scenario.labels,
          telemetry: prefetch.telemetry,
          ...(prefetch.data.adapterData.type === "voice"
            ? { callerEnv: prefetch.data.adapterData.callerEnv }
            : {}),
          ...hookCallsEnvironment(prefetch.data.adapterData),
          ...redTeamRunEnvironment(prefetch.data.scenario),
        },
      });
    }

    const result = await childSession.execute({
      ...prefetch.data,
      scenarioRunId: jobData.scenarioRunId,
      ...(jobData.keepData ? { keepData: true } : {}),
    });
    await this.finishExecution({
      jobData,
      result,
      startedAt,
      childStartedAt: childStartedAt ?? startedAt,
      jobLogger,
    });
  }

  /**
   * Prepares the run and resolves its prefetch, starting the child as soon as its environment is
   * known. Answers null when the run is already finished — cancelled, or refused by the prefetch.
   */
  private async prepareRun({
    jobData,
    jobLogger,
  }: {
    jobData: ExecutionJobData;
    jobLogger: Logger;
  }): Promise<{
    prefetch: ScenarioExecutionPrefetchResult & { success: true };
    childSession: ScenarioChildExecutionSession | null;
    childStartedAt: number | null;
  } | null> {
    const preparation = this.options.execution.prepare({
      context: {
        projectId: jobData.projectId,
        scenarioId: jobData.scenarioId,
        setId: jobData.setId,
        batchRunId: jobData.batchRunId,
        scenarioRunId: jobData.scenarioRunId,
        parameters: jobData.parameters,
        secretParameters: jobData.secretParameters,
      },
      target: jobData.target,
      ...(jobData.plan !== undefined ? { plan: jobData.plan } : {}),
      startedByUserId: jobData.startedByUserId,
      startedByApiKeyId: jobData.startedByApiKeyId,
    });
    const childEnvironment = await preparation.childEnvironment;
    let childSession: ScenarioChildExecutionSession | null = null;
    let childStartedAt: number | null = null;
    // A stop that landed while the run was preparing must never get as far as a child.
    if (
      childEnvironment &&
      !this.options.pool.wasCancelled(jobData.scenarioRunId) &&
      !(await this.cancelled.wasBatchStopped(jobData))
    ) {
      childStartedAt = nowInstant().epochMilliseconds;
      childSession = await this.options.childProcesses.start({
        jobData,
        environment: childEnvironment,
      });
    }

    let prefetch: ScenarioExecutionPrefetchResult;
    let batchStopped: boolean;
    try {
      prefetch = await preparation.result;
      // Inside the try: a stop mark that cannot be read fails the run, never leaks its child.
      batchStopped = await this.cancelled.wasBatchStopped(jobData);
    } catch (error) {
      await this.releaseChild({ childSession, scenarioRunId: jobData.scenarioRunId });

      throw error;
    }

    if (this.options.pool.wasCancelled(jobData.scenarioRunId)) {
      await this.releaseChild({ childSession, scenarioRunId: jobData.scenarioRunId });
      await this.cancelled.close(jobData, "Cancelled before execution started");

      return null;
    }

    if (batchStopped) {
      await this.releaseChild({ childSession, scenarioRunId: jobData.scenarioRunId });
      await this.cancelled.close(jobData, BATCH_STOPPED_RUN_ERROR);

      return null;
    }

    if (!prefetch.success) {
      await this.releaseChild({ childSession, scenarioRunId: jobData.scenarioRunId });
      ScenarioProcessorService.logPrefetchFailure({ jobLogger, prefetchResult: prefetch });
      await this.handleFailed({ jobData, error: prefetch.error });

      return null;
    }

    return { prefetch, childSession, childStartedAt };
  }

  /**
   * Releases whatever this run is holding. A child session deregisters itself as it aborts; without
   * one, the pool is still holding a registration that nothing else will release.
   */
  private async releaseChild({
    childSession,
    scenarioRunId,
  }: {
    childSession: ScenarioChildExecutionSession | null;
    scenarioRunId: string;
  }): Promise<void> {
    if (childSession) {
      await childSession.abort();

      return;
    }

    this.options.pool.deregisterChild(scenarioRunId);
  }

  private async finishExecution(input: {
    jobData: ExecutionJobData;
    result: ScenarioExecutionResult;
    startedAt: number;
    childStartedAt: number;
    jobLogger: Logger;
  }): Promise<void> {
    const { jobData, result, startedAt, childStartedAt, jobLogger } = input;
    const durationMs = nowInstant().epochMilliseconds - startedAt;
    const childDurationMs = nowInstant().epochMilliseconds - childStartedAt;

    if (result.success) {
      await this.recordHooks({ jobData, result, jobLogger });
      await this.handleSucceeded({ jobData, result, jobLogger });
      this.options.metrics.completed(durationMs);
      jobLogger.info({ success: true, durationMs, childDurationMs }, "Scenario job completed");

      return;
    }

    if (result.cancelled) {
      await this.cancelled.close(jobData, result.error);

      return;
    }

    this.options.metrics.failed();
    jobLogger.warn(
      {
        success: false,
        ...scenarioRunFailureFacts({ error: result.error }),
        durationMs,
        childDurationMs,
      },
      "Scenario job completed with failure",
    );
    await this.handleFailed({
      jobData,
      error: result.error,
      notScored: isRunNotScored(result.hooks),
    });
    await this.recordHooks({ jobData, result, jobLogger });
  }

  /** Records the hook results the child reported; see `ScenarioRunRecordsService.recordHooks`. */
  recordHooks(input: RunRecordInput): Promise<void> {
    return this.records.recordHooks(input);
  }

  /** Records what a run that ran to the end reported; see `ScenarioRunRecordsService`. */
  handleSucceeded(input: RunRecordInput): Promise<void> {
    return this.records.recordSucceeded(input);
  }
}
