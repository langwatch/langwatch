import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";

import { EvaluatorsApiError } from "./errors";
import type {
  CreateEvaluatorBody,
  DeleteEvaluatorResponse,
  EvaluatorLabelResponse,
  EvaluatorResponse,
  EvaluatorRestoreResponse,
  EvaluatorTemplate,
  EvaluatorTestResult,
  EvaluatorVersionSelector,
  EvaluatorVersionsResponse,
  TestEvaluatorBody,
  UpdateEvaluatorBody,
} from "./types";

/**
 * Service for retrieving evaluator resources via the LangWatch API.
 *
 * Provides read-only access to project evaluators with computed fields.
 */
export class EvaluatorsApiService {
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
    throwIfHandledError({ operation, error, message });
    throw new EvaluatorsApiError(message, operation, error, resolvedStatus);
  }

  /**
   * Fetches all evaluators for the project.
   */
  async getAll(): Promise<EvaluatorResponse[]> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/evaluators");
    return unwrapApiResult({
      operation: "fetch all evaluators",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Fetches a single evaluator by its ID or slug, at the latest version unless a `label` or a
   * `version` is asked for. The slug also takes a suffix: `toxicity:production` or `toxicity:2`.
   */
  async get(idOrSlug: string, selector: EvaluatorVersionSelector = {}): Promise<EvaluatorResponse> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/evaluators/{idOrSlug}", {
      params: { path: { idOrSlug }, query: selector },
    });
    return unwrapApiResult({
      operation: `fetch evaluator with ID or slug "${idOrSlug}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** The evaluators that ship with LangWatch, ready to turn on as online evaluations. */
  async listTemplates(): Promise<EvaluatorTemplate[]> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/evaluators/templates");
    return unwrapApiResult({
      operation: "list evaluator templates",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Creates a new evaluator.
   */
  async create(params: CreateEvaluatorBody): Promise<EvaluatorResponse> {
    const { data, error, response } = await this.apiClient.POST("/api/v1/evaluators", {
      body: params,
    });
    return unwrapApiResult({
      operation: "create evaluator",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Updates an evaluator by its ID.
   */
  async update(id: string, params: UpdateEvaluatorBody): Promise<EvaluatorResponse> {
    const { data, error, response } = await this.apiClient.PUT("/api/v1/evaluators/{id}", {
      params: { path: { id } },
      body: params,
    });
    return unwrapApiResult({
      operation: `update evaluator with ID "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Deletes (archives) an evaluator by its ID.
   */
  async delete(id: string): Promise<DeleteEvaluatorResponse> {
    const { data, error, response } = await this.apiClient.DELETE("/api/v1/evaluators/{id}", {
      params: { path: { id } },
    });
    return unwrapApiResult({
      operation: `delete evaluator with ID "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** Every version of the evaluator, newest first, with the labels on each. */
  async listVersions(id: string): Promise<EvaluatorVersionsResponse> {
    const { data, error, response } = await this.apiClient.GET(
      "/api/v1/evaluators/{evaluatorId}/versions",
      { params: { path: { evaluatorId: id } } },
    );
    return unwrapApiResult({
      operation: `list versions of evaluator "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Judges up to 50 rows and stores no evaluation result. The judge calls are paid, up to
   * `limitUsd`. A second call is a new paid run, so do not retry one blindly.
   */
  async test(body: TestEvaluatorBody): Promise<EvaluatorTestResult> {
    const { data, error, response } = await this.apiClient.POST("/api/v1/evaluators/test", {
      body,
    });
    return unwrapApiResult({
      operation: "test the evaluator",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /**
   * Writes a whole older version back as the newest one: its settings replace the current ones.
   * `saved` is false when the evaluator already was that version.
   */
  async restoreVersion(
    id: string,
    version: number,
    body: { commitMessage?: string } = {},
  ): Promise<EvaluatorRestoreResponse> {
    const { data, error, response } = await this.apiClient.POST(
      "/api/v1/evaluators/{evaluatorId}/versions/{version}/restore",
      { params: { path: { evaluatorId: id, version } }, body },
    );
    return unwrapApiResult({
      operation: `restore version ${version} of evaluator "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** Points a deploy label, such as `production`, at one of the evaluator's versions. */
  async assignLabel(id: string, label: string, version: number): Promise<EvaluatorLabelResponse> {
    const { data, error, response } = await this.apiClient.PUT(
      "/api/v1/evaluators/{evaluatorId}/labels/{label}",
      { params: { path: { evaluatorId: id, label } }, body: { version } },
    );
    return unwrapApiResult({
      operation: `deploy label "${label}" of evaluator "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** Removes a deploy label from the evaluator. */
  async removeLabel(id: string, label: string): Promise<{ label: string; removed: true }> {
    const { data, error, response } = await this.apiClient.DELETE(
      "/api/v1/evaluators/{evaluatorId}/labels/{label}",
      { params: { path: { evaluatorId: id, label } } },
    );
    return unwrapApiResult({
      operation: `remove label "${label}" of evaluator "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    }) as { label: string; removed: true };
  }
}
