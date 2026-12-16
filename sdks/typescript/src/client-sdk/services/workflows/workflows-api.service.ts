import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { ExperimentsApiService } from "@/client-sdk/services/experiments/experiments-api.service";
import { mapRunResultsToRows } from "@/client-sdk/services/experiments/mapResults";
import type {
  RunWithResultsOptions,
  ExperimentRunWithResults,
} from "@/client-sdk/services/experiments/platformTypes";
import {
  pollExperimentRun,
  rebaseUrlToEndpoint,
  fetchResultsWithRetry,
} from "@/client-sdk/services/experiments/run-status";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import { resolveEndpoint } from "@/internal/endpoint";
import type { paths } from "@/internal/generated/openapi/api-client";

export type WorkflowResponse = NonNullable<
  paths["/api/v1/workflows"]["get"]["responses"]["200"]["content"]["application/json"]
>[number];

export type WorkflowDeleteResponse =
  paths["/api/v1/workflows/{id}"]["delete"]["responses"]["200"]["content"]["application/json"];

/**
 * Body for `POST /api/v1/workflows/{workflowId}/evaluate`. `data` and `dataset_id`
 * are mutually exclusive on the server (400 if both are sent).
 */
interface WorkflowEvaluateRequest {
  version_id?: string;
  data?: Record<string, unknown>[];
  dataset_id?: string;
  /** Version of the saved dataset to evaluate; its current content when absent. */
  dataset_version?: number;
  parameters?: Record<string, string | number | boolean>;
  row_indices?: number[];
}

/**
 * Response from `POST /api/v1/workflows/{workflowId}/evaluate`. Hand-written
 * because the route is not yet exposed via the generated OpenAPI types.
 */
interface WorkflowEvaluateResponse {
  run_id: string;
  run_url: string;
  workflow_version_id: string;
  version: string;
}

export class WorkflowsApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "WorkflowsApiError";
  }
}

export class WorkflowsApiService {
  private readonly apiClient: LangwatchApiClient;
  private readonly experimentsApiService: ExperimentsApiService;
  private readonly endpoint: string;

  constructor(config?: Pick<InternalConfig, "langwatchApiClient"> & { endpoint?: string }) {
    // The run URLs this service rebases and the requests it issues have to
    // name the same host, so a caller that supplies only an endpoint gets a
    // client built on that endpoint rather than on the environment.
    this.endpoint = resolveEndpoint(config?.endpoint);
    this.apiClient =
      config?.langwatchApiClient ?? createLangWatchApiClient(undefined, this.endpoint);
    this.experimentsApiService = new ExperimentsApiService({
      langwatchApiClient: this.apiClient,
    });
  }

  private handleApiError(operation: string, error: unknown, response?: Response): never {
    const resolvedStatus = response?.status ?? extractStatusFromResponse(error);
    const message = formatApiErrorForOperation({
      operation: operation,
      error: error,
      options: {
        status: resolvedStatus,
      },
    });
    throw new WorkflowsApiError(message, operation, error, resolvedStatus);
  }

  private async postUndeclaredEndpoint<T>({
    path,
    body,
    operation,
  }: {
    path: string;
    body?: unknown;
    operation: string;
  }): Promise<T> {
    type UntypedClient = {
      POST: (
        path: string,
        init?: { body?: unknown; parseAs?: "json" },
      ) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
    };

    let result: { data?: unknown; error?: unknown; response: Response };
    try {
      result = await (this.apiClient as unknown as UntypedClient).POST(path, {
        ...(body !== undefined ? { body } : {}),
        parseAs: "json",
      });
    } catch (error) {
      this.handleApiError(operation, error);
    }

    return unwrapApiResult({
      operation,
      data: result.data,
      error: result.error,
      response: result.response,
      onError: this.handleApiError.bind(this),
    }) as T;
  }

  async getAll(): Promise<WorkflowResponse[]> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/workflows");
    return unwrapApiResult({
      operation: "list workflows",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async get(id: string): Promise<WorkflowResponse> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/workflows/{id}", {
      params: { path: { id } },
    });
    return unwrapApiResult({
      operation: `get workflow "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async delete(id: string): Promise<WorkflowDeleteResponse> {
    const { data, error, response } = await this.apiClient.DELETE("/api/v1/workflows/{id}", {
      params: { path: { id } },
    });
    return unwrapApiResult({
      operation: `delete workflow "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Run a studio workflow evaluation and return per-row structured results.
   * @param workflowId - The studio workflow id
   * @param options - Optional inputs and polling configuration
   */
  async run(
    workflowId: string,
    options: RunWithResultsOptions & { versionId?: string } = {},
  ): Promise<ExperimentRunWithResults> {
    const body: WorkflowEvaluateRequest = {};
    if (options.versionId !== undefined) body.version_id = options.versionId;
    if (options.data !== undefined) body.data = options.data;
    if (options.datasetId !== undefined) body.dataset_id = options.datasetId;
    if (options.datasetVersion !== undefined) body.dataset_version = options.datasetVersion;
    if (options.parameters !== undefined) body.parameters = options.parameters;
    if (options.rowIndices !== undefined) body.row_indices = options.rowIndices;

    const startResponse = await this.postUndeclaredEndpoint<WorkflowEvaluateResponse>({
      path: `/api/v1/workflows/${encodeURIComponent(workflowId)}/evaluate`,
      body,
      operation: `run workflow evaluation for "${workflowId}"`,
    });

    const runId = startResponse.run_id;

    const { status, summary } = await pollExperimentRun({
      runId,
      getStatus: (id) => this.experimentsApiService.getV3RunStatus(id),
      pollInterval: options.pollInterval,
      timeout: options.timeout,
      onProgress: options.onProgress,
    });

    // ClickHouse can lag right after completion: retry the results read through
    // the brief 404 / empty-dataset window when the run reported rows. Mirrors
    // the experiment path and the python SDK.
    const results = await fetchResultsWithRetry({
      getResults: () => this.experimentsApiService.getV3RunResults({ runId }),
      isEmpty: (r) => (r.dataset?.length ?? 0) === 0,
      expectsRows: (summary.totalCells ?? 0) > 0,
      delay: options.pollInterval,
    });

    // Rebase the run URL onto the configured endpoint so a self-hosted run does
    // not surface a cloud (app.langwatch.ai) link.
    const rawRunUrl = startResponse.run_url ?? summary.runUrl;
    const runUrl = rawRunUrl ? rebaseUrlToEndpoint(rawRunUrl, this.endpoint) : "";

    const feedback = await this.experimentsApiService.readRunFeedback({
      experiment: results.experimentId,
      runId,
    });

    return {
      runId,
      runUrl,
      status,
      summary,
      rows: mapRunResultsToRows(results, feedback.feedback),
      feedbackStatus: feedback.status,
    };
  }
}
