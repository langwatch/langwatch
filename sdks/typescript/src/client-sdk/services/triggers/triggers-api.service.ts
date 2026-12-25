import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import type { InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import type { paths } from "@/internal/generated/openapi/api-client";

export type TriggerResponse = NonNullable<
  paths["/api/v1/triggers"]["get"]["responses"]["200"]["content"]["application/json"]
>[number];

export type CreateTriggerBody = NonNullable<
  paths["/api/v1/triggers"]["post"]["requestBody"]
>["content"]["application/json"];

export type UpdateTriggerBody = NonNullable<
  paths["/api/v1/triggers/{triggerId}"]["patch"]["requestBody"]
>["content"]["application/json"];

export type TriggerDeleteResponse =
  paths["/api/v1/triggers/{triggerId}"]["delete"]["responses"]["200"]["content"]["application/json"];

export class TriggersApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "TriggersApiError";
  }
}

export class TriggersApiService {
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
    throw new TriggersApiError(message, operation, error, resolvedStatus);
  }

  async getAll(): Promise<TriggerResponse[]> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/triggers");
    return unwrapApiResult({
      operation: "list triggers",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async get(id: string): Promise<TriggerResponse> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/triggers/{triggerId}", {
      params: { path: { triggerId: id } },
    });
    return unwrapApiResult({
      operation: `get trigger "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async create(params: CreateTriggerBody): Promise<TriggerResponse> {
    const { data, error, response } = await this.apiClient.POST("/api/v1/triggers", {
      body: params,
    });
    return unwrapApiResult({
      operation: "create trigger",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async update(id: string, params: UpdateTriggerBody): Promise<TriggerResponse> {
    const { data, error, response } = await this.apiClient.PATCH("/api/v1/triggers/{triggerId}", {
      params: { path: { triggerId: id } },
      body: params,
    });
    return unwrapApiResult({
      operation: `update trigger "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async delete(id: string): Promise<TriggerDeleteResponse> {
    const { data, error, response } = await this.apiClient.DELETE("/api/v1/triggers/{triggerId}", {
      params: { path: { triggerId: id } },
    });
    return unwrapApiResult({
      operation: `delete trigger "${id}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }
}
