import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import { mergeHeaders } from "@/client-sdk/services/_shared/merge-headers";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { resolveEndpoint } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

export interface MonitorResponse {
  id: string;
  name: string;
  slug: string;
  checkType: string;
  enabled: boolean;
  executionMode: string;
  sample: number;
  level: string;
  evaluatorId: string | null;
  preconditions: unknown[];
  parameters: Record<string, unknown>;
  mappings: Record<string, unknown>;
  threadIdleTimeout: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMonitorBody {
  name: string;
  checkType: string;
  executionMode?: string;
  sample?: number;
  level?: string;
  preconditions?: unknown[];
  parameters?: Record<string, unknown>;
  mappings?: Record<string, unknown>;
}

export interface UpdateMonitorBody {
  name?: string;
  enabled?: boolean;
  executionMode?: string;
  sample?: number;
  preconditions?: unknown[];
  parameters?: Record<string, unknown>;
  mappings?: Record<string, unknown>;
}

export interface MonitorDeleteResponse {
  id: string;
  deleted: boolean;
}

export class MonitorsApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "MonitorsApiError";
  }
}

export class MonitorsApiService {
  private readonly apiKey: string;
  private readonly endpoint: string;

  constructor(config?: { apiKey?: string; endpoint?: string }) {
    this.apiKey = config?.apiKey ?? scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
    this.endpoint = resolveEndpoint(config?.endpoint);
  }

  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const response = await langwatchFetch(`${this.endpoint}${path}`, {
      ...options,
      headers: mergeHeaders(
        { ...buildRequestHeaders({ apiKey: this.apiKey }), "Content-Type": "application/json" },
        options?.headers,
      ),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let parsed: unknown = errorText;
      try {
        parsed = JSON.parse(errorText);
      } catch {
        // leave as raw text
        void 0;
      }
      const message = formatApiErrorMessage({
        error: parsed,
        options: { status: response.status },
      });
      throwIfHandledError({
        operation: options?.method ?? "GET",
        error: parsed,
        status: response.status,
        message: `HTTP ${response.status}: ${message}`,
      });
      throw new MonitorsApiError(
        `HTTP ${response.status}: ${message}`,
        options?.method ?? "GET",
        parsed,
        response.status,
      );
    }

    return response.json() as Promise<T>;
  }

  async getAll(): Promise<MonitorResponse[]> {
    return this.request<MonitorResponse[]>("/api/v1/monitors");
  }

  async get(id: string): Promise<MonitorResponse> {
    return this.request<MonitorResponse>(`/api/v1/monitors/${encodeURIComponent(id)}`);
  }

  async create(body: CreateMonitorBody): Promise<MonitorResponse> {
    return this.request<MonitorResponse>("/api/v1/monitors", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async update(id: string, body: UpdateMonitorBody): Promise<MonitorResponse> {
    return this.request<MonitorResponse>(`/api/v1/monitors/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  async toggle(id: string, enabled: boolean): Promise<MonitorResponse> {
    return this.request<MonitorResponse>(`/api/v1/monitors/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    });
  }

  async delete(id: string): Promise<MonitorDeleteResponse> {
    return this.request<MonitorDeleteResponse>(`/api/v1/monitors/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }
}
