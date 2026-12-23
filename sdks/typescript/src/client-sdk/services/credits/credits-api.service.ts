import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import type { paths } from "@/internal/generated/openapi/api-client";

/** The organisation's credits as an API key reads them: balance, payer and auto top-up. */
export type CreditsRead =
  paths["/api/v1/credits"]["get"]["responses"]["200"]["content"]["application/json"];

export class CreditsApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "CreditsApiError";
  }
}

/** GET /api/v1/credits: needs organization:view at the organisation (ADR-250 d. 19). */
export class CreditsApiService {
  private readonly apiClient: LangwatchApiClient;

  constructor(config?: Pick<InternalConfig, "langwatchApiClient">) {
    this.apiClient = config?.langwatchApiClient ?? createLangWatchApiClient();
  }

  private handleApiError(operation: string, error: unknown, response?: Response): never {
    const resolvedStatus = response?.status ?? extractStatusFromResponse(error);
    const message = formatApiErrorForOperation({
      operation,
      error,
      options: { status: resolvedStatus },
    });
    throwIfHandledError({ operation, error, message });
    throw new CreditsApiError(message, operation, error, resolvedStatus);
  }

  async get(): Promise<CreditsRead> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/credits");
    return unwrapApiResult({
      operation: "read credits",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }
}
