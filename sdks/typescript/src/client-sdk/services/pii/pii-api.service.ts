import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import { projectInScope } from "@/client-sdk/services/_shared/project-in-scope";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { resolveEndpoint } from "@/internal/endpoint";
import {
  createLangWatchFetch,
  langwatchFetch,
  type LangWatchFetch,
} from "@/internal/http/langwatchFetch";

export type PiiLevel = "essential" | "strict";

export interface PiiChatMessage {
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface PiiRedactRequest {
  texts?: string[];
  messages?: PiiChatMessage[];
  level?: PiiLevel;
  mapping?: Record<string, string>;
  /** The `mappingId` an earlier call answered; without it a new one is issued. */
  mappingId?: string;
}

export interface PiiEntity {
  placeholder: string;
  type: string;
  index?: number;
  /** UTF-16 offsets in the original string. */
  start?: number;
  end?: number;
  /** For messages: `content`, `content.<j>.text` or `tool_calls.<k>.function.arguments`. */
  path?: string;
}

export interface PiiRedactResponse {
  texts?: string[];
  messages?: PiiChatMessage[];
  /** Every placeholder with its value, the ones passed in included. */
  mapping: Record<string, string>;
  /** The conversation's mapping id: the one sent, or a new one. */
  mappingId?: string;
  entities: PiiEntity[];
}

export class PiiApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "PiiApiError";
  }
}

export interface PiiApiConfig {
  apiKey?: string;
  endpoint?: string;
  projectId?: string;
  /** The transport, for a proxying client or a test double. Redirects follow LangWatch's rule. */
  fetch?: typeof globalThis.fetch;
}

/** POST /api/v1/pii/redact. Restoring needs no call: see `restore`. */
export class PiiApiService {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly configuredProjectId: string | undefined;
  private readonly send: LangWatchFetch;

  constructor(config?: PiiApiConfig) {
    this.send = config?.fetch ? createLangWatchFetch({ fetch: config.fetch }) : langwatchFetch;
    this.apiKey = config?.apiKey ?? scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
    this.endpoint = resolveEndpoint(config?.endpoint);
    this.configuredProjectId = config?.projectId;
  }

  async redact(request: PiiRedactRequest): Promise<PiiRedactResponse> {
    const projectId = await projectInScope({
      configuredProjectId: this.configuredProjectId,
      apiKey: this.apiKey,
      endpoint: this.endpoint,
    });
    const response = await this.send(`${this.endpoint}/api/v1/pii/redact`, {
      method: "POST",
      headers: {
        ...buildRequestHeaders({ apiKey: this.apiKey, projectId }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let parsed: unknown = errorText;
      try {
        parsed = JSON.parse(errorText);
      } catch {
        void 0;
      }
      // The request is text that may hold personal data: only the platform's
      // answer reaches the message, never what was sent.
      const message = `HTTP ${response.status}: ${formatApiErrorMessage({
        error: parsed,
        options: { status: response.status },
      })}`;
      throwIfHandledError({ operation: "POST", error: parsed, status: response.status, message });
      throw new PiiApiError(message, response.status, parsed);
    }

    const body = (await response.json()) as Partial<PiiRedactResponse>;
    return {
      ...body,
      mapping: body.mapping ?? {},
      entities: body.entities ?? [],
    };
  }
}
