import { getConfig, requireApiKey } from "./config.ts";
import { LangWatchApiError, MCP_IDENTITY_HEADERS, makeRequest } from "./langwatch-api.ts";

const CLOUD_ENDPOINT = "https://app.langwatch.ai";
const CLOUD_GATEWAY_URL = "https://gateway.langwatch.ai";
const LOCAL_GATEWAY_URL = "http://localhost:5563";
/** The SDK helper's rule (sdks/typescript/src/internal/endpoint.ts): a bare localhost URL. */
const LOCAL_ENDPOINT = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** One LangWatch model's listed price, in its own unit (tokens or characters). */
export interface LangWatchModelPricing {
  is_average?: boolean;
  input_per_1m_tokens_usd?: number;
  output_per_1m_tokens_usd?: number;
  per_1m_characters_usd?: number;
  tiers?: {
    input_per_1m_tokens_usd?: number;
    below_input_tokens?: number;
    charged_from?: string;
  }[];
}

export interface LangWatchModel {
  id: string;
  owned_by?: string;
  pricing?: LangWatchModelPricing;
}

export interface CreditsRead {
  available: boolean;
  balanceUsd: number;
  runningLow: boolean;
  payer: string;
  spentFromCreditsThisMonthUsd: number;
  autoTopUp: {
    status: string;
    amountUsd: number | null;
    thresholdUsd: number | null;
    monthlyLimitUsd: number | null;
    chargedThisMonthUsd: number;
    limitReached: boolean;
  };
}

/** Thrown before any request when no gateway may be guessed for this endpoint. */
export class GatewayUrlRequiredError extends Error {
  readonly code = "gateway_url_required";
}

/**
 * The gateway set in config, else the one that matches a Cloud or local endpoint. A
 * self-hosted endpoint gets none: the key is never sent to a host nobody named.
 */
export function resolveGatewayUrl({
  gatewayUrl,
  endpoint,
}: {
  gatewayUrl?: string;
  endpoint: string;
}): string {
  if (gatewayUrl) return gatewayUrl.replace(/\/+$/, "");
  if (endpoint === CLOUD_ENDPOINT) return CLOUD_GATEWAY_URL;
  if (LOCAL_ENDPOINT.test(endpoint)) return LOCAL_GATEWAY_URL;
  throw new GatewayUrlRequiredError(
    `Cannot tell which gateway serves ${endpoint}. Set LANGWATCH_GATEWAY_URL to your LangWatch gateway's URL.`,
  );
}

function gatewayErrorOf({ status, body }: { status: number; body: string }): LangWatchApiError {
  let code: string | undefined;
  let message = body;
  try {
    const parsed = JSON.parse(body) as {
      error?: { code?: string; type?: string; message?: string };
    };
    code = parsed.error?.code ?? parsed.error?.type;
    message = parsed.error?.message ?? body;
  } catch {
    // Not the gateway's JSON shape: keep the raw body as the message.
  }
  const lines = [`LangWatch gateway error ${status}: ${message}`];
  if (code) lines.push(`Code: ${code}`);
  return new LangWatchApiError(lines.join("\n"), status, body, { code });
}

/** The LangWatch models this key can call, with their prices, from the gateway's `/v1/models`. */
export async function listLangWatchModels(): Promise<LangWatchModel[]> {
  const config = getConfig();
  const gateway = resolveGatewayUrl({ gatewayUrl: config.gatewayUrl, endpoint: config.endpoint });
  const response = await fetch(`${gateway}/v1/models`, {
    headers: { ...MCP_IDENTITY_HEADERS, Authorization: `Bearer ${requireApiKey()}` },
  });
  const body = await response.text();
  if (!response.ok) throw gatewayErrorOf({ status: response.status, body });
  return modelsOf({ gateway, status: response.status, body });
}

/** A 200 without a model list is a wrong gateway URL, not a key that can call nothing. */
function modelsOf({
  gateway,
  status,
  body,
}: {
  gateway: string;
  status: number;
  body: string;
}): LangWatchModel[] {
  let data: unknown;
  try {
    data = (JSON.parse(body) as { data?: unknown }).data;
  } catch {
    data = undefined;
  }
  if (Array.isArray(data)) return data as LangWatchModel[];
  throw new LangWatchApiError(
    `${gateway}/v1/models answered without a list of models. Check that LANGWATCH_GATEWAY_URL points at your LangWatch gateway.\nCode: gateway_unexpected_response`,
    status,
    body,
    { code: "gateway_unexpected_response" },
  );
}

/** The organization's credits: balance, who pays, auto top-up and its monthly limit. */
export async function getCredits(): Promise<CreditsRead> {
  return makeRequest("GET", "/api/v1/credits") as Promise<CreditsRead>;
}
