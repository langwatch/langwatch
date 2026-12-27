import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import { mergeHeaders } from "@/client-sdk/services/_shared/merge-headers";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { resolveEndpoint } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

/** The levels an online evaluation runs at; `thread` is the older name of `conversation`. */
export type MonitorLevel = "trace" | "conversation" | "thread" | "batch";

/** When a conversation counts as ended: any one of the three. */
export interface MonitorEndRule {
  /** The span attribute `langwatch.conversation.ended` ends it. */
  onEndedAttribute: boolean;
  /** One LangWatchQL condition over `traces` that ends it when a trace matches. */
  alsoEndsWhen: string | null;
  /** Minutes with no new trace that end it. */
  quietMinutes: number | null;
}

/** When a batch runs: a five-field cron in a time zone, over `windowDays` when sent. */
export interface MonitorSchedule {
  cron: string;
  timezone: string;
  windowDays?: number;
}

/** The query fields of an online evaluation; one left out of an update keeps what is saved. */
export interface MonitorQueryFields {
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
}

/** One "Only when" condition: `field` is a trace field such as `input` or `metadata.labels`. */
export interface MonitorPrecondition {
  field: string;
  rule: "contains" | "not_contains" | "matches_regex" | "is";
  value: string;
  /** Which key of the field is read, such as `plan` of `metadata.value`. */
  key?: string;
  subkey?: string;
}

/** One reason a query cannot be saved or counted. */
export interface MonitorQueryIssue {
  field: string;
  code: string;
  message: string;
  at?: { line: number; column: number };
}

/** The engine an estimate prices a draft as. */
export interface MonitorEstimateEngine {
  kind: string;
  model?: string;
  prompt?: string;
  questions?: number;
}

/** The query and end rule the online evaluation editor starts with at a level. */
export interface MonitorQueryDefaults {
  level: string;
  isAvailable: boolean;
  query: string;
  variables: string[];
  endRule: MonitorEndRule | null;
  evaluator: {
    checkType: string;
    variables: string[];
    needsAll: boolean;
    missingVariables: string[];
    engine: MonitorEstimateEngine;
  } | null;
}

export interface DescribeMonitorQueryBody {
  level: string;
  query: string;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
}

export type MonitorQueryDescription =
  | {
      valid: true;
      matchPlan: { mode: string; variables: { name: string }[] };
      deterministicIssues?: MonitorQueryIssue[];
    }
  | { valid: false; issues: MonitorQueryIssue[] };

export interface EstimateMonitorBody {
  level: string;
  query: string;
  sample?: number;
  engine: MonitorEstimateEngine;
  /** The "Only when" conditions the matches must also meet. */
  preconditions?: MonitorPrecondition[];
}

interface MonitorDailyFigure {
  perDay: number;
  isAtLeast: boolean;
}

export type MonitorMatchedUnit = "trace" | "conversation";

/** What a draft matches and costs a day: numbers and issues, never trace content. */
export type MonitorEstimate =
  | {
      valid: true;
      window: { days: number; start: string; end: string };
      traces: MonitorDailyFigure;
      matched: MonitorDailyFigure;
      /** What `matched` counts; absent from an older LangWatch. */
      matchedUnit?: MonitorMatchedUnit;
      calls: MonitorDailyFigure;
      costPerCallUsd: number | null;
      costPerDayUsd: number | null;
      /** How the cost was priced; absent from an older LangWatch. */
      pricing?: { basis: string; detail?: string };
      countedAt: string;
      isCached: boolean;
    }
  | { valid: false; issues: MonitorQueryIssue[] };

export interface MonitorResponse extends MonitorQueryFields {
  id: string;
  name: string;
  slug: string;
  checkType: string;
  enabled: boolean;
  executionMode: string;
  sample: number;
  level: string;
  evaluatorId: string | null;
  preconditions: MonitorPrecondition[];
  parameters: Record<string, unknown>;
  mappings: Record<string, unknown>;
  threadIdleTimeout: number | null;
  createdAt: string;
  updatedAt: string;
  evaluatorLabel?: string | null;
  platformUrl?: string;
}

export interface CreateMonitorBody extends MonitorQueryFields {
  name: string;
  checkType: string;
  /** False saves it switched off; an older LangWatch ignores it. */
  enabled?: boolean;
  executionMode?: string;
  sample?: number;
  level?: string;
  evaluatorId?: string;
  evaluatorLabel?: string | null;
  preconditions?: MonitorPrecondition[];
  parameters?: Record<string, unknown>;
  mappings?: Record<string, unknown>;
}

export interface UpdateMonitorBody extends MonitorQueryFields {
  checkType?: string;
  level?: string;
  evaluatorId?: string | null;
  evaluatorLabel?: string | null;
  name?: string;
  enabled?: boolean;
  executionMode?: string;
  sample?: number;
  preconditions?: MonitorPrecondition[];
  parameters?: Record<string, unknown>;
  mappings?: Record<string, unknown>;
}

/** A tool span seen in the last 7 days, which a template judging one tool can be pointed at. */
export interface MonitorTemplateSpanName {
  name: string;
  count: number;
}

export interface ApplyMonitorTemplatesBody {
  templates: { templateId: string; span?: string }[];
  /** The models the judges run on; the project's defaults when left out. */
  models?: { llmJudge?: string; decision?: string };
}

export interface AppliedMonitorTemplates {
  created: { templateId: string; monitorId: string; evaluatorId: string; name: string }[];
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

  /** The query the editor starts with at a level, and what an evaluator reads from it. */
  async getDefaults(params: {
    level: string;
    evaluatorId?: string;
  }): Promise<MonitorQueryDefaults> {
    const search = new URLSearchParams({ level: params.level });
    if (params.evaluatorId) search.set("evaluatorId", params.evaluatorId);
    return this.request<MonitorQueryDefaults>(`/api/v1/monitors/defaults?${search.toString()}`);
  }

  /** Checks a query without saving it: its match plan, or every issue. */
  async describeQuery(body: DescribeMonitorQueryBody): Promise<MonitorQueryDescription> {
    return this.request<MonitorQueryDescription>("/api/v1/monitors/describe-query", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  /** Counts what a draft matches a day and what judging it costs. */
  async estimate(body: EstimateMonitorBody): Promise<MonitorEstimate> {
    return this.request<MonitorEstimate>("/api/v1/monitors/estimate", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  /** The tool spans of the last 7 days, most frequent first. */
  async listTemplateSpanNames(): Promise<{ names: MonitorTemplateSpanName[] }> {
    return this.request<{ names: MonitorTemplateSpanName[] }>(
      "/api/v1/monitors/template-span-names",
    );
  }

  /** Creates an evaluator and a running monitor for each template named. */
  async applyTemplates(body: ApplyMonitorTemplatesBody): Promise<AppliedMonitorTemplates> {
    return this.request<AppliedMonitorTemplates>("/api/v1/monitors/templates/apply", {
      method: "POST",
      body: JSON.stringify(body),
    });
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
