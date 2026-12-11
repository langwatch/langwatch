import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import { mergeHeaders } from "@/client-sdk/services/_shared/merge-headers";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
/**
 * The `/api/v1/onboarding` family. CLI-only, deliberately not exported from
 * the client SDK's public index (an application reports traces, not its own
 * onboarding).
 */
import { buildAuthHeaders } from "@/internal/api/auth";
import { scopedApiKey } from "@/internal/credentialContext";
import { resolveEndpoint } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

export type GuidedOnboardingPath = "llmops" | "coding" | "gateway" | "governance";

/** The start picked on Langy's governance opener; "call" is the choice, never a booking. */
export type LangyStart = "coding" | "call";

export interface GuidedOnboardingState {
  paths: GuidedOnboardingPath[];
  currentPath?: GuidedOnboardingPath;
  donePaths: GuidedOnboardingPath[];
  provider?: string;
  providerModel?: string;
  tourCompletedAt?: string;
  tourSkippedAt?: string;
  providerSkippedAt?: string;
  conversationId?: string;
  tourReplays?: number;
  langyStart?: LangyStart;
}

export class OnboardingApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "OnboardingApiError";
  }
}

export class OnboardingApiService {
  private readonly apiKey: string;
  private readonly endpoint: string;

  constructor(config?: { apiKey?: string; endpoint?: string }) {
    this.apiKey = config?.apiKey ?? scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
    this.endpoint = resolveEndpoint(config?.endpoint);
  }

  getGuidedState(): Promise<GuidedOnboardingState> {
    return this.request<GuidedOnboardingState>("getGuidedState", "/api/v1/onboarding/guided");
  }

  completePath(path: string): Promise<GuidedOnboardingState> {
    return this.request<GuidedOnboardingState>(
      "completePath",
      `/api/v1/onboarding/guided/paths/${encodeURIComponent(path)}/complete`,
      { method: "POST" },
    );
  }

  recordLangyStart(start: LangyStart): Promise<GuidedOnboardingState> {
    return this.request<GuidedOnboardingState>(
      "recordLangyStart",
      `/api/v1/onboarding/guided/start/${encodeURIComponent(start)}`,
      { method: "POST" },
    );
  }

  private async request<T>(operation: string, path: string, options?: RequestInit): Promise<T> {
    const response = await langwatchFetch(`${this.endpoint}${path}`, {
      ...options,
      headers: mergeHeaders(
        { ...buildAuthHeaders({ apiKey: this.apiKey }), "Content-Type": "application/json" },
        options?.headers,
      ),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let parsed: unknown = errorText;
      try {
        parsed = JSON.parse(errorText);
      } catch {
        /* non-JSON body — pass through as-is */
        void 0;
      }
      const message = formatApiErrorMessage({
        error: parsed,
        options: { status: response.status },
      });
      throwIfHandledError({ operation, error: parsed, status: response.status, message });
      throw new OnboardingApiError(message, operation, parsed, response.status);
    }

    return (await response.json()) as T;
  }
}
