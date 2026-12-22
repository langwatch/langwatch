import   { readFailedBody } from "@/client-sdk/services/_shared/read-failed-body";
import { buildSdkIdentityHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { resolveEndpoint, resolveGatewayUrl } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

/** One price as GET /v1/models lists it: only the units the model is priced in. */
export interface ModelPricing {
  is_average: boolean;
  pricing_version?: string;
  input_per_1m_tokens_usd?: number;
  output_per_1m_tokens_usd?: number;
  per_1m_characters_usd?: number;
  tiers?: {
    below_input_tokens?: number | null;
    input_per_1m_tokens_usd: number;
    pricing_version?: string;
    charged_from?: string;
  }[];
}

/** One model on the gateway's list, in the OpenAI shape plus its price. */
export interface LangWatchModel {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  pricing?: ModelPricing;
}

/** A Decisions question: a yes/no predicate, or a choice between values. */
export type DecisionQuestion =
  | { type: "predicate"; name: string; instructions: string }
  | {
      type: "choice";
      name: string;
      instructions: string;
      choices: { value: string | number | boolean; description?: string }[];
    };

export interface DecideParams {
  model: string;
  /** The text the questions are asked about; sent as the Decisions `input`. */
  state: string;
  questions: DecisionQuestion[];
}

/** The gateway's Decisions answer, as it sent it. */
export interface DecisionResult {
  model: string;
  answers: (Record<string, unknown> & { type: string; name: string })[];
  usage?: Record<string, unknown>;
}

export interface PiiEntity {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface PiiDetectResult {
  entities: PiiEntity[];
  usage?: Record<string, unknown>;
}

export interface PiiRedactResult {
  text: string;
  entities?: PiiEntity[];
  usage?: Record<string, unknown>;
}

export class ModelsApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    /** The gateway's stable code, e.g. `credits_exhausted`; read it, never the message. */
    public readonly code?: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "ModelsApiError";
  }
}

const errorPart = (body: unknown): { code?: string; message?: string } => {
  if (typeof body !== "object" || body === null) return {};
  const inner = (body as { error?: unknown }).error;
  const source = (typeof inner === "object" && inner !== null ? inner : body) as Record<
    string,
    unknown
  >;
  const code = [source.code, source.type].find((value) => typeof value === "string");
  const message = typeof source.message === "string" ? source.message : undefined;
  return { code, message };
};

/**
 * LangWatch's own models on the AI gateway, with the same API key: the list with prices,
 * Decisions and PII. Chat stays on the OpenAI SDK pointed at the gateway. A charged call is
 * sent once and never retried. Spec: specs/typescript-sdk/models-helper.feature.
 */
export class ModelsApiService {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly gatewayUrl: string | undefined;

  readonly pii = {
    /** Finds personal data in a text: each entity with its type and place. */
    detect: ({ text }: { text: string }): Promise<PiiDetectResult> =>
      this.request({
        operation: "detect PII",
        method: "POST",
        path: "/v1/pii/detect",
        body: { text },
      }),
    /** Returns the text with personal data replaced by type markers. */
    redact: ({ text }: { text: string }): Promise<PiiRedactResult> =>
      this.request({
        operation: "redact PII",
        method: "POST",
        path: "/v1/pii/redact",
        body: { text },
      }),
  };

  constructor(config?: { endpoint?: string; apiKey?: string; gatewayUrl?: string }) {
    this.endpoint = resolveEndpoint(config?.endpoint);
    this.apiKey = config?.apiKey ?? scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
    this.gatewayUrl = config?.gatewayUrl;
  }

  /** The LangWatch models this key may call, each with its price. */
  async list(): Promise<LangWatchModel[]> {
    const { data } = await this.request<{ data: LangWatchModel[] }>({
      operation: "list models",
      method: "GET",
      path: "/v1/models",
    });
    return data;
  }

  /** Asks a LangWatch model typed questions about a state, on the Decisions route. */
  decide({ model, state, questions }: DecideParams): Promise<DecisionResult> {
    return this.request({
      operation: `decide with ${model}`,
      method: "POST",
      path: "/v1/decisions",
      body: { model, input: state, questions },
    });
  }

  private gateway(operation: string): string {
    const gateway = resolveGatewayUrl({ gatewayUrl: this.gatewayUrl, endpoint: this.endpoint });
    if (gateway === null) {
      throw new ModelsApiError(
        `${operation}: no AI gateway address for ${this.endpoint}. Set LANGWATCH_GATEWAY_URL to your gateway's URL.`,
        operation,
        "gateway_url_required",
      );
    }
    return gateway;
  }

  private async request<T>({
    operation,
    method,
    path,
    body,
  }: {
    operation: string;
    method: "GET" | "POST";
    path: string;
    body?: unknown;
  }): Promise<T> {
    const response = await langwatchFetch(`${this.gateway(operation)}${path}`, {
      method,
      signal: AbortSignal.timeout(60_000),
      headers: {
        ...buildSdkIdentityHeaders(),
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const failed = await readFailedBody(response);
      const { code, message } = errorPart(failed);
      throw new ModelsApiError(
        `${operation}: ${message ?? `the gateway answered ${response.status}`}`,
        operation,
        code,
        response.status,
        failed,
      );
    }
    return (await response.json()) as T;
  }
}
