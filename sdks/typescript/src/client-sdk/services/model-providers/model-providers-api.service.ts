import {
  extractStatusFromResponse,
  formatApiErrorForOperation,
} from "@/client-sdk/services/_shared/format-api-error";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { unwrapApiResult } from "@/client-sdk/services/_shared/unwrap-api-result";
import { type InternalConfig } from "@/client-sdk/types";
import { createLangWatchApiClient, type LangwatchApiClient } from "@/internal/api/client";
import type { paths } from "@/internal/generated/openapi/api-client";

export type ModelProvidersListResponse =
  paths["/api/v1/model-providers"]["get"]["responses"]["200"]["content"]["application/json"];

export type UpdateModelProviderBody = NonNullable<
  paths["/api/v1/model-providers/{provider}"]["put"]["requestBody"]
>["content"]["application/json"];

export type OrganizationModelProvidersListResponse =
  paths["/api/v1/model-providers/organization"]["get"]["responses"]["200"]["content"]["application/json"];

export type OrganizationModelProvider = OrganizationModelProvidersListResponse["providers"][number];

export type UpdateOrganizationModelProviderBody = NonNullable<
  paths["/api/v1/model-providers/organization/{provider}"]["put"]["requestBody"]
>["content"]["application/json"];

export type CreateOrganizationModelProviderBody = NonNullable<
  paths["/api/v1/model-providers/organization/{provider}"]["post"]["requestBody"]
>["content"]["application/json"];

export class ModelProvidersApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ModelProvidersApiError";
  }
}

export class ModelProvidersApiService {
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
    throw new ModelProvidersApiError(message, operation, error, resolvedStatus);
  }

  async list(): Promise<ModelProvidersListResponse> {
    const { data, error, response } = await this.apiClient.GET("/api/v1/model-providers");
    return unwrapApiResult({
      operation: "list model providers",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  async set(
    provider: string,
    params: UpdateModelProviderBody,
  ): Promise<ModelProvidersListResponse> {
    const { data, error, response } = await this.apiClient.PUT(
      "/api/v1/model-providers/{provider}",
      {
        params: { path: { provider } },
        body: params,
      },
    );
    return unwrapApiResult({
      operation: `set model provider "${provider}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** The key's organization's own provider rows, credentials masked. */
  async listForOrganization(): Promise<OrganizationModelProvidersListResponse> {
    const { data, error, response } = await this.apiClient.GET(
      "/api/v1/model-providers/organization",
    );
    return unwrapApiResult({
      operation: "list organization model providers",
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** Creates or updates the organization-level row of `provider` (or the row `id` names). */
  async setForOrganization(
    provider: string,
    params: UpdateOrganizationModelProviderBody,
  ): Promise<OrganizationModelProvider> {
    const { data, error, response } = await this.apiClient.PUT(
      "/api/v1/model-providers/organization/{provider}",
      {
        params: { path: { provider } },
        body: params,
      },
    );
    return unwrapApiResult({
      operation: `set organization model provider "${provider}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }

  /** Adds a row of `provider` next to any the organization already holds, credentials masked. */
  async createForOrganization(
    provider: string,
    params: CreateOrganizationModelProviderBody,
  ): Promise<OrganizationModelProvider> {
    const { data, error, response } = await this.apiClient.POST(
      "/api/v1/model-providers/organization/{provider}",
      {
        params: { path: { provider } },
        body: params,
      },
    );
    return unwrapApiResult({
      operation: `create organization model provider "${provider}"`,
      data,
      error,
      response,
      onError: this.handleApiError.bind(this),
    });
  }
}
