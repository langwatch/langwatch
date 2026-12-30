import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import type { paths } from "@/internal/generated/openapi/api-client";

export type AnalyticsTimeseriesBody = NonNullable<
  paths["/api/v1/analytics/timeseries"]["post"]["requestBody"]
>["content"]["application/json"];

export type AnalyticsTimeseriesResponse =
  paths["/api/v1/analytics/timeseries"]["post"]["responses"]["200"]["content"]["application/json"];

export class AnalyticsApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "AnalyticsApiError";
  }
}

export class AnalyticsApiService {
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
    throw new AnalyticsApiError(message, operation, error, resolvedStatus);
  }

  async timeseries(params: AnalyticsTimeseriesBody): Promise<AnalyticsTimeseriesResponse> {
    const { data, error, response } = await this.apiClient.POST("/api/v1/analytics/timeseries", {
      body: params,
    });
    return unwrapApiResult({
      operation: "query analytics",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }
}
