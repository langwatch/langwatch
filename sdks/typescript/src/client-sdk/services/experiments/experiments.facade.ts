/**
 * ExperimentsFacade - Entry point for the experiments API
 */

import { isFailedResponse } from "@/client-sdk/services/_shared/failed-response";
import type { LangwatchApiClient } from "@/internal/api/client";
import { isLangWatchHandledError } from "@/internal/api/errors";
import type { Logger } from "@/logger";

import { Experiment } from "./experiment";
import { ExperimentsApiService, toRunStartRequest } from "./experiments-api.service";
import type {
  ExperimentRunStartResponse,
  ExperimentRunStatusResponse,
} from "./experiments-api.service";
import { mapRunResultsToRows } from "./mapResults";
import {
  ExperimentsApiError,
  ExperimentNotFoundError,
  ExperimentTimeoutError,
  ExperimentRunFailedError,
} from "./platformErrors";
import type {
  ExperimentConcurrencyOptions,
  ExperimentRunResult,
  RunWithResultsOptions,
  ExperimentRunWithResults,
  ExperimentRunSummary,
} from "./platformTypes";
import { printSummary } from "./printSummary";
import { evaluatorTalliesMissing, failedEvaluationsOf, MISSING_TALLIES_MESSAGE } from "./run-gate";
import { pollExperimentRun, rebaseUrlToEndpoint, fetchResultsWithRetry } from "./run-status";
import type { ExperimentInitOptions } from "./types";

const DEFAULT_POLL_INTERVAL = 2000;
const DEFAULT_TIMEOUT = 600000; // 10 minutes

/**
 * Asserts the shape of a raw endpoint's body. `data` types `undefined` on a
 * `withRawResponse` op (undescribable), so an `as` cast has no overlap; the
 * type comes in through this generic, the same trust boundary the API service's helpers use.
 */
function rawResponseData<T>(data: unknown): T {
  return data as T;
}

type ExperimentsFacadeConfig = {
  langwatchApiClient: LangwatchApiClient;
  endpoint: string;
  apiKey: string;
  logger: Logger;
};

/**
 * Facade for creating experiment sessions and running platform-configured experiments
 */
export class ExperimentsFacade {
  private readonly config: ExperimentsFacadeConfig;
  private readonly apiService: ExperimentsApiService;

  constructor(config: ExperimentsFacadeConfig) {
    this.config = config;
    this.apiService = new ExperimentsApiService({
      langwatchApiClient: config.langwatchApiClient,
    });
  }

  /**
   * Initialize a new experiment session (SDK-defined).
   * @param name - Name of the experiment (used as slug)
   * @param options - Optional configuration
   */
  async init(name: string, options?: ExperimentInitOptions): Promise<Experiment> {
    return Experiment.init(name, {
      apiClient: this.config.langwatchApiClient,
      endpoint: this.config.endpoint,
      apiKey: this.config.apiKey,
      logger: this.config.logger,
      ...options,
    });
  }

  /**
   * Run a platform-configured experiment (Experiments Workbench). Prints a
   * summary and exits with code 1 on failure, unless `exitOnFailure: false`.
   * @param slug - The slug of the experiment (found in the experiment URL)
   * @param options - Optional inputs (data, datasetId, parameters, rowIndices),
   *   overrides and polling
   */
  async run(
    slug: string,
    options?: RunWithResultsOptions & ExperimentConcurrencyOptions,
  ): Promise<ExperimentRunResult> {
    this.config.logger.info(`Running platform experiment: ${slug}`);
    const result = await this.runWithPolling(slug, options);
    return result;
  }

  /**
   * Run a platform experiment and return per-row structured results.
   * @param slug - The slug of the experiment (found in the experiment URL)
   * @param options - Optional inputs and polling configuration
   */
  async runWithResults(
    slug: string,
    options: RunWithResultsOptions & ExperimentConcurrencyOptions = {},
  ): Promise<ExperimentRunWithResults> {
    this.config.logger.info(`Running platform experiment with results: ${slug}`);

    const body = toRunStartRequest({
      data: options.data,
      datasetId: options.datasetId,
      datasetVersion: options.datasetVersion,
      parameters: options.parameters,
      rowIndices: options.rowIndices,
      concurrency: options.concurrency,
    });

    const startResponse = await this.apiService.startV3Run({ slug, body });
    const { runId } = startResponse;

    const { status, summary } = await pollExperimentRun({
      runId,
      getStatus: (id) => this.apiService.getV3RunStatus(id),
      pollInterval: options.pollInterval,
      timeout: options.timeout,
      onProgress: options.onProgress,
    });

    // ClickHouse can lag right after completion: the results endpoint may 404
    // ("not yet available") or return 200 with an empty dataset before the rows
    // materialize. Retry both cases when the run reported rows, mirroring the
    // python SDK, instead of failing or returning an empty result.
    const results = await fetchResultsWithRetry({
      getResults: () => this.apiService.getV3RunResults({ runId, experimentSlug: slug }),
      isEmpty: (r) => (r.dataset?.length ?? 0) === 0,
      expectsRows: (summary.totalCells ?? 0) > 0,
      delay: options.pollInterval ?? DEFAULT_POLL_INTERVAL,
    });

    // Always return the URL rebased onto the configured endpoint, so a
    // self-hosted run does not surface a cloud (app.langwatch.ai) link. Both
    // the start response and the summary carry the platform's own URL; whichever
    // is present gets its domain replaced. Mirrors the python SDK.
    const rawRunUrl = startResponse.runUrl ?? summary.runUrl;
    const runUrl = rawRunUrl ? rebaseUrlToEndpoint(rawRunUrl, this.config.endpoint) : "";

    const feedback = await this.apiService.readRunFeedback({ experiment: slug, runId });
    if (feedback.status !== "complete") {
      this.config.logger.warn(`Run ${runId} feedback is ${feedback.status}`);
    }

    return {
      runId,
      runUrl,
      status,
      summary,
      rows: mapRunResultsToRows(results, feedback.feedback),
      feedbackStatus: feedback.status,
    };
  }

  /**
   * Run an experiment and wait for completion using polling
   */
  private async runWithPolling(
    slug: string,
    options: RunWithResultsOptions & ExperimentConcurrencyOptions = {},
  ): Promise<ExperimentRunResult> {
    const pollInterval = options.pollInterval ?? DEFAULT_POLL_INTERVAL;
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;

    // Start the run
    const startResponse = await this.startRun(slug, {
      data: options.data,
      datasetId: options.datasetId,
      datasetVersion: options.datasetVersion,
      parameters: options.parameters,
      rowIndices: options.rowIndices,
      concurrency: options.concurrency,
    });
    const { runId } = startResponse;

    // Use the run URL from API but replace domain with configured endpoint
    const apiRunUrl = startResponse.runUrl ?? "";
    const runUrl = apiRunUrl ? rebaseUrlToEndpoint(apiRunUrl, this.config.endpoint) : "";

    console.log(`Started experiment run: ${runId}`);
    if (runUrl) {
      console.log(`Follow live: ${runUrl}`);
    }

    const total = startResponse.total;
    let lastProgress = 0;

    // Print initial progress
    if (total > 0) {
      process.stdout.write(`Progress: 0/${total} (0%)`);
    }
    options.onProgress?.(0, total);

    const startTime = Date.now();

    // Poll until complete
    while (true) {
      if (Date.now() - startTime > timeout) {
        console.log(); // Newline after progress
        const finalStatus = await this.getRunStatus(runId);
        throw new ExperimentTimeoutError(runId, finalStatus.progress, finalStatus.total);
      }

      await this.sleep(pollInterval);

      const status = await this.getRunStatus(runId);
      const progress = status.progress;

      // Update progress display if changed
      if (progress !== lastProgress && status.total > 0) {
        const percentage = Math.round((progress / status.total) * 100);
        process.stdout.write(`\rProgress: ${progress}/${status.total} (${percentage}%)`);
        lastProgress = progress;
      }

      options.onProgress?.(status.progress, status.total);

      if (status.status === "completed") {
        console.log(); // Newline after progress
        const summary = status.summary ?? {};
        return this.buildResult(runId, "completed", summary, runUrl ?? "");
      }

      if (status.status === "failed") {
        console.log(); // Newline after progress
        throw new ExperimentRunFailedError(runId, status.error ?? "Unknown error");
      }

      if (status.status === "stopped") {
        console.log(); // Newline after progress
        return this.buildResult(
          runId,
          "stopped",
          status.summary ?? {
            runId,
            totalCells: status.total,
            completedCells: status.progress,
            failedCells: 0,
            duration: Date.now() - startTime,
          },
          runUrl ?? "",
        );
      }
    }
  }

  /**
   * Start an experiment run
   */
  private async startRun(
    slug: string,
    inputs: Parameters<typeof toRunStartRequest>[0] = {},
  ): Promise<ExperimentRunStartResponse> {
    const body = toRunStartRequest(inputs);
    let response;
    try {
      response = await this.config.langwatchApiClient.POST("/api/v1/experiments/{slug}/run", {
        params: {
          path: { slug },
        },
        ...(body !== undefined ? { body } : {}),
      });
    } catch (error) {
      if (isLangWatchHandledError(error)) {
        this.handleStartRunError(slug, error.body, error.httpStatus);
      }
      throw error;
    }

    if (isFailedResponse({ error: response.error, response: response.response })) {
      this.handleStartRunError(slug, response.error, response.response.status);
    }

    // `/api/v1/experiments/{slug}/run` is declared `withRawResponse`
    // (`experiment-v3.rest.ts:208`), so the typed client's `data` is
    // `undefined` here — the document cannot describe a raw response's body.
    // The real shape is restored from the last document that had it
    // (`openapi-document.json` at `0a0f549cfd^`).
    return rawResponseData<ExperimentRunStartResponse>(response.data);
  }

  /**
   * Get the status of a run
   */
  private async getRunStatus(runId: string): Promise<ExperimentRunStatusResponse> {
    let response;
    try {
      response = await this.config.langwatchApiClient.GET("/api/v1/experiments/runs/{runId}", {
        params: {
          path: { runId },
        },
      });
    } catch (error) {
      if (isLangWatchHandledError(error)) {
        this.handleRunStatusError(runId, error.body, error.httpStatus);
      }
      throw error;
    }

    if (isFailedResponse({ error: response.error, response: response.response })) {
      this.handleRunStatusError(runId, response.error, response.response.status);
    }

    // Declared `withRawResponse`; see startRun above.
    return rawResponseData<ExperimentRunStatusResponse>(response.data);
  }

  private handleStartRunError(slug: string, error: unknown, status: number): never {
    if (status === 404) {
      throw new ExperimentNotFoundError(slug);
    }

    if (status === 401) {
      throw new ExperimentsApiError("Unauthorized - check your API key", 401);
    }

    let errorMessage = `Failed to start experiment: ${slug}`;
    if (typeof error === "object" && error !== null && "error" in error) {
      if (typeof error.error === "string") {
        errorMessage = error.error;
      }
    }
    throw new ExperimentsApiError(errorMessage, status);
  }

  private handleRunStatusError(runId: string, error: unknown, status: number): never {
    if (status === 404) {
      throw new ExperimentsApiError(`Run not found: ${runId}`, 404);
    }

    if (status === 401) {
      throw new ExperimentsApiError("Unauthorized - check your API key", 401);
    }

    let errorMessage = `Failed to get run status: ${runId}`;
    if (typeof error === "object" && error !== null && "error" in error) {
      if (typeof error.error === "string") {
        errorMessage = error.error;
      }
    }
    throw new ExperimentsApiError(errorMessage, status);
  }

  /**
   * Build the result object from API response
   */
  private buildResult(
    runId: string,
    status: "completed" | "failed" | "stopped",
    summary: ExperimentRunSummary,
    runUrl: string,
  ): ExperimentRunResult {
    const completedCells = summary.completedCells ?? 0;
    const failedCells = summary.failedCells ?? 0;
    const duration = summary.duration ?? 0;

    const totalPassed = summary.totalPassed ?? completedCells - failedCells;
    const totalFailed = summary.totalFailed ?? failedCells;
    const passRate =
      summary.passRate ?? (completedCells > 0 ? (totalPassed / completedCells) * 100 : 0);

    const result: ExperimentRunResult = {
      runId,
      status,
      passed: totalPassed,
      failed: totalFailed,
      passRate,
      duration,
      runUrl,
      summary,
      printSummary: (options = true) => {
        const { exitOnFailure = true, failOnEvaluatorFailures = false } =
          typeof options === "boolean" ? { exitOnFailure: options } : options;
        printSummary({
          runId,
          status,
          passed: totalPassed,
          failed: totalFailed,
          passRate,
          duration,
          runUrl: summary.runUrl ?? runUrl,
          summary,
        });

        // The default gate is unchanged. Failed evaluations fail the job only when asked:
        // failing on them by default would turn existing green CI red.
        const talliesMissing = failOnEvaluatorFailures && evaluatorTalliesMissing(summary);
        if (talliesMissing) console.error(MISSING_TALLIES_MESSAGE);
        const evaluationsFailed =
          talliesMissing || (failOnEvaluatorFailures && failedEvaluationsOf(summary) > 0);
        if (exitOnFailure && (totalFailed > 0 || evaluationsFailed)) {
          process.exit(1);
        }
      },
      toString: () =>
        `ExperimentRunResult { status: ${status.toUpperCase()}, passed: ${totalPassed}, failed: ${totalFailed}, passRate: ${passRate.toFixed(1)}%, duration: ${(duration / 1000).toFixed(1)}s }`,
    };

    // Custom Node.js inspect for console.log
    (result as Record<string | symbol, unknown>)[Symbol.for("nodejs.util.inspect.custom")] = () =>
      result.toString();

    return result;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
