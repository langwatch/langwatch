import type { Verdict } from "./decision.ts";
/**
 * The production candidate's route (ADR-223 v23): Claude on AWS Bedrock in the EU, asked through
 * our own AI gateway's `/v1/messages` on the eval's own virtual key, in the body production sends
 * and read with production's reader.
 */
import {
  signUpDecisionMessagesBodyOf,
  signUpDecisionTextOf,
  signUpDecisionToolAnswerOf,
  type SignUpDecisionPrompt,
} from "./question.ts";
import type { SignUpRow } from "./rows.ts";

export type GatewayConfig = Readonly<{ endpoint: string; apiKey: string }>;

export type GatewayFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** How long one row waits on the gateway; production waits 2 s, the eval measures the model. */
const GATEWAY_TIMEOUT_MS = 30_000;
/** The Messages API version the gateway's `/v1/messages` is spoken in, as production sends it. */
const ANTHROPIC_VERSION = "2023-06-01";

/** The gateway's Messages route and the eval key, or null when no candidate asks through it. */
export function gatewayConfigOf({
  env,
  needed,
}: {
  env: NodeJS.ProcessEnv;
  needed: boolean;
}): GatewayConfig | null {
  if (!needed) return null;
  const url = env.SIGNUP_SCREENING_GATEWAY_URL?.trim() ?? "";
  const apiKey = env.SIGNUP_SCREENING_GATEWAY_KEY?.trim() ?? "";
  const missing = Object.entries({
    SIGNUP_SCREENING_GATEWAY_URL: url,
    SIGNUP_SCREENING_GATEWAY_KEY: apiKey,
  })
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) throw new Error(`${missing.join(", ")} must be set`);
  const origin = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  return { endpoint: `${origin}/v1/messages`, apiKey };
}

/** Production's Messages body for the row: the prompt's words, the row's text, a forced tool. */
export function gatewayRequestBodyOf({
  model,
  row,
  prompt,
}: {
  model: string;
  row: SignUpRow;
  prompt: SignUpDecisionPrompt;
}): Record<string, unknown> {
  const { door, email, name, companyName } = row;
  const text = signUpDecisionTextOf({ door, email, name, companyName });
  return signUpDecisionMessagesBodyOf({ model, prompt, text });
}

/** The answer tool's refuse probability, read as production reads it; a refusal names a status. */
export function gatewayVerdictOf({ status, body }: { status: number; body: unknown }): Verdict {
  if (status < 200 || status >= 300) {
    return { kind: "no_answer", reason: "error", details: `gateway answered ${status}` };
  }
  const read = signUpDecisionToolAnswerOf({ body });
  if (read.kind === "no_answer") {
    return {
      kind: "no_answer",
      reason: "unknown_label",
      details: "no answer to the sign-up question",
    };
  }
  const { refuseProbability } = read;
  const label = refuseProbability >= 0.5 ? "refuse" : "allow";
  return { kind: "answered", label, refuseProbability, exact: true };
}

/** Asks the gateway about one row. A thrown call is a no-answer, never a crash of the run. */
export async function askThroughGateway({
  fetch,
  config,
  row,
  model,
  prompt,
}: {
  fetch: GatewayFetch;
  config: GatewayConfig;
  row: SignUpRow;
  model: string;
  prompt: SignUpDecisionPrompt;
}): Promise<Verdict> {
  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify(gatewayRequestBodyOf({ model, row, prompt })),
      redirect: "error",
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
    const body: unknown = response.ok ? await response.json() : undefined;
    return gatewayVerdictOf({ status: response.status, body });
  } catch (error) {
    const details = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { kind: "no_answer", reason: "error", details: details.slice(0, 300) };
  }
}
