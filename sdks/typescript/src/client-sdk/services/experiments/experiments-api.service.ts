import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import type { paths } from "@/internal/generated/openapi/api-client";

import type { ExperimentRunSummary } from "./platformTypes";

export interface ExperimentRunStartResponse {
  runId: string;
  status: "running";
  total: number;
  runUrl?: string;
}

/**
 * Optional body for `POST /api/evaluations/v3/{slug}/run`. `data` and
 * `dataset_id` are mutually exclusive on the server (400 if both are sent).
 */
export interface ExperimentRunStartRequest {
  data?: Record<string, unknown>[];
  dataset_id?: string;
  /** Version of the saved dataset to run; overrides the version the experiment pins. */
  dataset_version?: number;
  parameters?: Record<string, string | number | boolean>;
  row_indices?: number[];
  concurrency?: number;
  /** How many times every dataset row runs against every target, 1 to 5. */
  repeat?: number;
}

/**
 * Build the snake_case run-start request body from camelCase options.
 */
export const toRunStartRequest = ({
  data,
  datasetId,
  datasetVersion,
  parameters,
  rowIndices,
  concurrency,
  repeat,
}: {
  data?: Record<string, unknown>[];
  datasetId?: string;
  datasetVersion?: number;
  parameters?: Record<string, string | number | boolean>;
  rowIndices?: number[];
  concurrency?: number;
  repeat?: number;
}): ExperimentRunStartRequest | undefined => {
  const body: ExperimentRunStartRequest = {};
  if (data !== undefined) body.data = data;
  if (datasetId !== undefined) body.dataset_id = datasetId;
  if (datasetVersion !== undefined) body.dataset_version = datasetVersion;
  if (parameters !== undefined) body.parameters = parameters;
  if (rowIndices !== undefined) body.row_indices = rowIndices;
  if (concurrency !== undefined) body.concurrency = concurrency;
  if (repeat !== undefined) body.repeat = repeat;
  return Object.keys(body).length > 0 ? body : undefined;
};

/**
 * `GET /api/v1/experiments/runs/{runId}` is `withRawResponse`, so no
 * document will ever type this body. Restored from the last document that
 * had it (`openapi-document.json` at `0a0f549cfd^`), not invented.
 */
export interface ExperimentRunStatusResponse {
  runId: string;
  status: "pending" | "running" | "completed" | "failed" | "stopped";
  /** Cells finished so far */
  progress: number;
  /** Cells in the run */
  total: number;
  /** Unix milliseconds */
  startedAt?: number;
  /** Unix milliseconds; set once the run is no longer running */
  finishedAt?: number;
  /** Present when completed */
  summary?: ExperimentRunSummary & {
    /** Non-zero means some rows may be missing from the stored results */
    chDispatchFailures?: number;
  };
  /** Stable failure code, present when failed. Not display copy. */
  error?: string;
  /** The full failure envelope, when the failure carried one */
  domainError?: {
    code: string;
    kind: string;
    message?: string;
    meta?: Record<string, unknown>;
    httpStatus?: number;
    fault?: string;
    traceId?: string;
    tips?: string[];
    docsUrl?: string;
  };
  /** Trace id for failures that carry no code, to quote in support */
  traceId?: string;
}

/**
 * Status payload for `GET /api/evaluations/v3/runs/{runId}` (polling).
 */
export interface ExperimentV3RunStatusResponse {
  runId: string;
  status: "pending" | "running" | "completed" | "failed" | "stopped";
  /** Number of cells completed */
  progress: number;
  /** Total number of cells */
  total: number;
  /** Unix timestamp when run started */
  startedAt?: number;
  /** Unix timestamp when run finished (completed/failed/stopped only) */
  finishedAt?: number;
  /** Execution summary (present when completed) */
  summary?: {
    runId?: string;
    totalCells?: number;
    completedCells?: number;
    failedCells?: number;
    /** Total execution time in milliseconds */
    duration?: number;
    /** URL to view the run in LangWatch */
    runUrl?: string;
  };
  /** Error message (present when failed) */
  error?: string;
}

/**
 * Summary entry returned by `GET /api/v1/experiments`. Mirrors
 * `experimentSummarySchema` from the control-plane Hono route. Hand-written
 * because the route is not yet exposed via the generated OpenAPI types.
 */
export interface ExperimentSummary {
  id: string;
  slug: string;
  name: string | null;
  type: string;
  workflowId: string | null;
  createdAt: string;
  updatedAt: string;
  runsCount: number;
  lastRunAt: string | null;
}

export interface ExperimentListPagination {
  page: number;
  pageSize: number;
  totalHits: number;
  hasMore: boolean;
}

export interface ExperimentListResponse {
  experiments: ExperimentSummary[];
  pagination: ExperimentListPagination;
}

/**
 * Per-run entry returned by `GET /api/v1/experiments/runs?experimentSlug=...`.
 * Mirrors `ExperimentRun` from the control plane.
 */
export interface ExperimentRunSummaryEntry {
  experimentId: string;
  runId: string;
  workflowVersion: {
    id: string;
    version: string;
    commitMessage: string;
    author: { name: string | null; image: string | null } | null;
  } | null;
  timestamps: {
    createdAt: number;
    updatedAt: number;
    finishedAt?: number | null;
    stoppedAt?: number | null;
  };
  progress?: number | null;
  total?: number | null;
  summary: {
    datasetCost?: number;
    evaluationsCost?: number;
    datasetAverageCost?: number;
    datasetAverageDuration?: number;
    evaluationsAverageCost?: number;
    evaluationsAverageDuration?: number;
    evaluations: Record<
      string,
      { name: string; averageScore: number | null; averagePassed?: number }
    >;
  };
}

export interface ExperimentRunsListResponse {
  experimentId: string;
  experimentSlug: string;
  runs: ExperimentRunSummaryEntry[];
  pagination: ExperimentListPagination;
}

/**
 * Per-row results for a completed experiment run.
 */
export interface ExperimentRunDatasetEntry {
  index: number;
  targetId?: string | null;
  entry: Record<string, unknown>;
  predicted?: Record<string, unknown>;
  cost?: number | null;
  duration?: number | null;
  error?: string | null;
  traceId?: string | null;
}

export interface ExperimentRunEvaluation {
  evaluator: string;
  name?: string | null;
  targetId?: string | null;
  status: "processed" | "skipped" | "error";
  index: number;
  score?: number | null;
  label?: string | null;
  passed?: boolean | null;
  details?: string | null;
  cost?: number | null;
  duration?: number | null;
  inputs?: Record<string, unknown> | null;
}

export interface ExperimentRunResultsResponse {
  experimentId: string;
  runId: string;
  projectId: string;
  workflowVersionId?: string | null;
  progress?: number | null;
  total?: number | null;
  /** How many times the run repeated every dataset row; absent or null ran each once. */
  repeat?: number | null;
  /** Resolves the targetId each dataset row and evaluation carries. */
  targets?: { id: string; name: string; type?: string }[] | null;
  dataset: ExperimentRunDatasetEntry[];
  evaluations: ExperimentRunEvaluation[];
  timestamps: {
    createdAt: number;
    updatedAt: number;
    finishedAt?: number | null;
    stoppedAt?: number | null;
  };
  /** Absent on servers that predate it; the CLI then derives it from the timestamps. */
  completeness?: ExperimentRunCompleteness;
}

/** `GET /api/v1/experiments/{experiment}/runs/{runId}/feedback`, asked under experiments:view. */
export interface ExperimentRunFeedbackResponse {
  /** Only verdicts on outputs the run still holds, newest first. */
  feedback: ExperimentResultFeedback[];
  /** More verdicts exist than the server read; the newest are returned. */
  isTruncated: boolean;
}

/**
 * How far a run's verdicts were read: all of them, only the newest (the server caps a read), or
 * none because the read failed or the key may not see them.
 */
export type ExperimentFeedbackStatus = "complete" | "truncated" | "unavailable";

/** One person's thumb, and comment, on one output of a run. */
export interface ExperimentResultFeedback {
  id: string;
  /** The run row of an output with no trace; a traced output is named by `traceId`. */
  rowIndex: number;
  targetId: string;
  traceId: string | null;
  verdict: "up" | "down";
  comment: string | null;
  /** The label the author gave the output, such as "Wrong tone"; null when none. */
  category: string | null;
  /** Null once the author's account is erased. */
  author: { id: string; name: string | null } | null;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  updatedAt: number;
}

/** What is stored of a run against what the run reported; `expected` is null when unreported. */
export interface ExperimentRunCompleteness {
  complete: boolean;
  dataset: { received: number; expected: number | null };
  evaluations: { received: number; expected: number | null };
}

/**
 * The workbench types below are projections of the generated OpenAPI `paths`, never
 * hand-written copies of them.
 */

/**
 * The experiment setup as the API carries it: datasets, targets and evaluators. Read it,
 * change it, send it back whole.
 */
export type ExperimentWorkbenchState =
  paths["/api/v1/experiments/{slug}/workbench-state"]["put"]["requestBody"]["content"]["application/json"]["state"];

export type ExperimentCreateResponse =
  paths["/api/v1/experiments"]["post"]["responses"]["200"]["content"]["application/json"];

/**
 * These endpoints are all `withRawResponse`, restored from the last
 * document that had them. The read answers one of two shapes, chosen by
 * `fields`: `state` splits the union the overloads promise.
 */
export interface ExperimentWorkbenchStateResponse {
  id: string;
  slug: string;
  name: string | null;
  state: ExperimentWorkbenchState | null;
  /** Send this back as expectedVersion to save safely */
  version: number;
  /** ISO 8601 timestamp of the last save */
  updatedAt: string;
}

/** What `fields: "version"` answers: the staleness probe without the setup. */
export interface ExperimentWorkbenchVersionProbe {
  id: string;
  slug: string;
  version: number;
  updatedAt: string;
}

export interface ExperimentSaveWorkbenchStateResponse {
  /** The version the save produced */
  version: number;
}

export interface ExperimentRestoreVersionResponse {
  /** The new version the restore wrote. History is never rewritten, so the
   * restored version is still in the list. */
  version: number;
}

export interface ExperimentVersionSummary {
  /** Restore this version by this number. Named versions run 1, 2, 3 with no
   * gaps. The autosave row also has a number, but it changes with every
   * save, so read it as a handle and not as a place in the history. */
  version: number;
  /** The setup version this row was written at. */
  counterVersion: number;
  /** True for the single autosave row, which every ordinary save rewrites in place */
  autoSaved: boolean;
  commitMessage: string | null;
  /** Who wrote it: user, langy or api */
  authorLabel: string;
  /** User id, when a person wrote it */
  authorId: string | null;
  /** ISO 8601 timestamp of the first write */
  createdAt: string;
  /** ISO 8601 timestamp of the last write */
  updatedAt: string;
}

export interface ExperimentVersionsResponse {
  /** Newest first, by `counterVersion` */
  versions: ExperimentVersionSummary[];
  /** Pass as `cursor` to read the next page, null on the last one */
  nextCursor: number | null;
}

export class ExperimentsApiServiceError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ExperimentsApiServiceError";
  }
}

/** How long the optional verdicts read may take before the results return without them. */
const FEEDBACK_READ_TIMEOUT_MS = 15_000;

export class ExperimentsApiService {
  private readonly apiClient: LangwatchApiClient;

  constructor(config?: Pick<InternalConfig, "langwatchApiClient">) {
    this.apiClient = config?.langwatchApiClient ?? createLangWatchApiClient();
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
    throw new ExperimentsApiServiceError(message, operation, error, resolvedStatus);
  }

  private async getUndeclaredEndpoint<T>({
    path,
    operation,
    signal,
  }: {
    path: string;
    operation: string;
    signal?: AbortSignal;
  }): Promise<T> {
    type UntypedClient = {
      GET: (
        path: string,
        init?: { parseAs?: "json"; signal?: AbortSignal },
      ) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
    };

    let result: { data?: unknown; error?: unknown; response: Response };
    try {
      result = await (this.apiClient as unknown as UntypedClient).GET(path, {
        parseAs: "json",
        signal,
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

  /**
   * Start a saved experiment by slug.
   */
  async startRun(
    slug: string,
    options: {
      parameters?: Record<string, string | number | boolean>;
      concurrency?: number;
      datasetVersion?: number;
      repeat?: number;
    } = {},
  ): Promise<ExperimentRunStartResponse> {
    const body = toRunStartRequest({
      parameters: options.parameters,
      concurrency: options.concurrency,
      datasetVersion: options.datasetVersion,
      repeat: options.repeat,
    });
    const { data, error, response } = await this.apiClient.POST("/api/v1/experiments/{slug}/run", {
      params: { path: { slug } },
      ...(body !== undefined ? { body } : {}),
    });
    return unwrapApiResult({
      operation: `start experiment run for "${slug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    }) as unknown as ExperimentRunStartResponse;
  }

  /**
   * Create an experiment.
   */
  async create({
    name,
    state,
  }: {
    name?: string;
    state?: ExperimentWorkbenchState;
  } = {}): Promise<ExperimentCreateResponse> {
    const { data, error, response } = await this.apiClient.POST("/api/v1/experiments", {
      body: {
        ...(name !== undefined ? { name } : {}),
        ...(state !== undefined ? { state } : {}),
      },
    });
    return unwrapApiResult({
      operation: "create experiment",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Read an experiment's setup, with the version to send back when saving.
   */
  async getWorkbenchState(options: {
    slug: string;
    fields: "version";
  }): Promise<ExperimentWorkbenchVersionProbe>;
  async getWorkbenchState(options: {
    slug: string;
    fields?: undefined;
  }): Promise<ExperimentWorkbenchStateResponse>;
  async getWorkbenchState({
    slug,
    fields,
  }: {
    slug: string;
    fields?: "version";
  }): Promise<ExperimentWorkbenchStateResponse | ExperimentWorkbenchVersionProbe> {
    const { data, error, response } = await this.apiClient.GET(
      "/api/v1/experiments/{slug}/workbench-state",
      {
        params: {
          path: { slug },
          ...(fields !== undefined ? { query: { fields } } : {}),
        },
      },
    );
    // The endpoint is declared `withRawResponse`, so the document cannot
    // describe `data`'s shape (it types as `undefined`); the response type
    // is asserted explicitly here rather than inferred, restored from the
    // last document that had it.
    return unwrapApiResult<ExperimentWorkbenchStateResponse | ExperimentWorkbenchVersionProbe>({
      operation: `get workbench state for "${slug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Save an experiment's setup.
   */
  async setWorkbenchState({
    slug,
    state,
    expectedVersion,
    commitMessage,
  }: {
    slug: string;
    state: ExperimentWorkbenchState;
    expectedVersion?: number;
    commitMessage?: string;
  }): Promise<ExperimentSaveWorkbenchStateResponse> {
    const { data, error, response } = await this.apiClient.PUT(
      "/api/v1/experiments/{slug}/workbench-state",
      {
        params: { path: { slug } },
        body: {
          state,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          ...(commitMessage !== undefined ? { commitMessage } : {}),
        },
      },
    );
    // Declared `withRawResponse`; see getWorkbenchState above.
    return unwrapApiResult<ExperimentSaveWorkbenchStateResponse>({
      operation: `save workbench state for "${slug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** The experiment's saved versions, newest first. */
  async listVersions({
    slug,
    limit,
    cursor,
  }: {
    slug: string;
    limit?: number;
    cursor?: number;
  }): Promise<ExperimentVersionsResponse> {
    const { data, error, response } = await this.apiClient.GET(
      "/api/v1/experiments/{slug}/versions",
      {
        params: {
          path: { slug },
          query: {
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== undefined ? { cursor } : {}),
          },
        },
      },
    );
    // Declared `withRawResponse`; see getWorkbenchState above.
    return unwrapApiResult<ExperimentVersionsResponse>({
      operation: `list versions for experiment "${slug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Bring an old version back by writing it forward as a new save. History is
   * never rewritten: the version restored from stays in the list.
   */
  async restoreVersion({
    slug,
    version,
  }: {
    slug: string;
    version: number;
  }): Promise<ExperimentRestoreVersionResponse> {
    const { data, error, response } = await this.apiClient.POST(
      "/api/v1/experiments/{slug}/versions/{version}/restore",
      { params: { path: { slug, version } } },
    );
    // Declared `withRawResponse`; see getWorkbenchState above.
    return unwrapApiResult<ExperimentRestoreVersionResponse>({
      operation: `restore version ${version} of experiment "${slug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async getRunStatus(runId: string): Promise<ExperimentRunStatusResponse> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/experiments/runs/{runId}", {
      params: { path: { runId } },
    });
    // Declared `withRawResponse`; see getWorkbenchState above.
    return unwrapApiResult<ExperimentRunStatusResponse>({
      operation: `get run status for "${runId}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * List experiments for the current project.
   */
  async listExperiments({
    pageSize,
    page,
  }: {
    pageSize?: number;
    page?: number;
  } = {}): Promise<ExperimentListResponse> {
    const search = new URLSearchParams();
    if (pageSize !== undefined) search.set("pageSize", String(pageSize));
    if (page !== undefined) search.set("page", String(page));
    const qs = search.toString();
    return this.getUndeclaredEndpoint<ExperimentListResponse>({
      path: `/api/v1/experiments${qs ? `?${qs}` : ""}`,
      operation: "list experiments",
    });
  }

  /**
   * List experiment runs for an experiment slug.
   */
  async listRuns({
    experimentSlug,
    pageSize,
    page,
  }: {
    experimentSlug: string;
    pageSize?: number;
    page?: number;
  }): Promise<ExperimentRunsListResponse> {
    const search = new URLSearchParams();
    search.set("experimentSlug", experimentSlug);
    if (pageSize !== undefined) search.set("pageSize", String(pageSize));
    if (page !== undefined) search.set("page", String(page));
    return this.getUndeclaredEndpoint<ExperimentRunsListResponse>({
      path: `/api/v1/experiments/runs?${search.toString()}`,
      operation: `list runs for experiment "${experimentSlug}"`,
    });
  }

  /**
   * Fetch per-row results for a completed experiment run.
   */
  async getRunResults({
    runId,
    experimentSlug,
  }: {
    runId: string;
    experimentSlug?: string;
  }): Promise<ExperimentRunResultsResponse> {
    const search = new URLSearchParams();
    if (experimentSlug) search.set("experimentSlug", experimentSlug);
    const qs = search.toString() ? `?${search.toString()}` : "";
    const body = await this.getUndeclaredEndpoint<ExperimentRunResultsResponse | null>({
      path: `/api/v1/experiments/runs/${encodeURIComponent(runId)}/results${qs}`,
      operation: `get run results for "${runId}"`,
    });
    if (body === null) {
      this.handleApiError(`get run results for "${runId}"`, {
        response: { status: 404 },
        data: { error: `Run not found: ${runId}` },
      });
    }
    return body;
  }

  /**
   * People's thumbs and comments on the outputs a run still holds. `experiment` is the
   * experiment's slug or id.
   */
  async getRunFeedback({
    experiment,
    runId,
    signal,
  }: {
    experiment: string;
    runId: string;
    signal?: AbortSignal;
  }): Promise<ExperimentRunFeedbackResponse> {
    const path =
      `/api/v1/experiments/${encodeURIComponent(experiment)}` +
      `/runs/${encodeURIComponent(runId)}/feedback`;
    return this.getUndeclaredEndpoint<ExperimentRunFeedbackResponse>({
      path,
      operation: `get feedback for run "${runId}"`,
      signal,
    });
  }

  /**
   * A run's verdicts for its result rows, never failing the read of the results themselves:
   * a refused, failed or late read (past `timeoutMs`) answers none, marked unavailable.
   */
  async readRunFeedback({
    experiment,
    runId,
    timeoutMs = FEEDBACK_READ_TIMEOUT_MS,
  }: {
    experiment: string;
    runId: string;
    timeoutMs?: number;
  }): Promise<{ feedback: ExperimentResultFeedback[]; status: ExperimentFeedbackStatus }> {
    const unavailable = { feedback: [], status: "unavailable" as const };
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof unavailable>((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve(unavailable);
      }, timeoutMs);
    });
    const read = this.getRunFeedback({ experiment, runId, signal: abort.signal }).then(
      (answer) => ({
        feedback: answer.feedback,
        status: answer.isTruncated ? ("truncated" as const) : ("complete" as const),
      }),
      () => unavailable,
    );
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Start a saved Evaluations V3 experiment by slug through the unified evaluations-v3
   * backend.
   */
  async startV3Run({
    slug,
    body,
  }: {
    slug: string;
    body?: ExperimentRunStartRequest;
  }): Promise<ExperimentRunStartResponse> {
    return this.postUndeclaredEndpoint<ExperimentRunStartResponse>({
      path: `/api/evaluations/v3/${encodeURIComponent(slug)}/run`,
      body,
      operation: `start evaluation run for "${slug}"`,
    });
  }

  /**
   * Poll the status of an Evaluations V3 run.
   *
   * Hits `GET /api/evaluations/v3/runs/{runId}`.
   */
  async getV3RunStatus(runId: string): Promise<ExperimentV3RunStatusResponse> {
    return this.getUndeclaredEndpoint<ExperimentV3RunStatusResponse>({
      path: `/api/evaluations/v3/runs/${encodeURIComponent(runId)}`,
      operation: `get run status for "${runId}"`,
    });
  }

  /**
   * Fetch per-row results for an Evaluations V3 run.
   */
  async getV3RunResults({
    runId,
    experimentSlug,
  }: {
    runId: string;
    experimentSlug?: string;
  }): Promise<ExperimentRunResultsResponse> {
    const search = new URLSearchParams();
    if (experimentSlug) search.set("experimentSlug", experimentSlug);
    const qs = search.toString() ? `?${search.toString()}` : "";
    const body = await this.getUndeclaredEndpoint<ExperimentRunResultsResponse | null>({
      path: `/api/evaluations/v3/runs/${encodeURIComponent(runId)}/results${qs}`,
      operation: `get run results for "${runId}"`,
    });
    if (body === null) {
      this.handleApiError(`get run results for "${runId}"`, {
        response: { status: 404 },
        data: { error: `Run not found: ${runId}` },
      });
    }
    return body;
  }
}
