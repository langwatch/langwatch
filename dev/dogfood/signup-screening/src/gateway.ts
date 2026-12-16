import type { Verdict } from "./decision.ts";
/**
 * The production candidate's route (ADR-223 v19): Jev asked through our own AI gateway's System One
 * route, on the eval's own virtual key, in the body production sends. The answer's probability of
 * refuse is read at full precision, as production reads it.
 */
import {
  SIGN_UP_DECISION_QUESTION_ID,
  signUpDecisionTextOf,
  type SignUpDecisionPrompt,
} from "./question.ts";
import type { SignUpRow } from "./rows.ts";

export type GatewayConfig = Readonly<{ endpoint: string; apiKey: string }>;

export type GatewayFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** How long one row waits on the gateway; production waits 2 s, the eval measures the model. */
const GATEWAY_TIMEOUT_MS = 30_000;

/** The gateway's System One route and the eval key, or null when no candidate asks through it. */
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
  return { endpoint: `${origin}/v1/systemone`, apiKey };
}

/** Jev's body: the model, the row's text as production builds it, the prompt's one question. */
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
  return {
    model,
    state: signUpDecisionTextOf({ door, email, name, companyName }),
    questions: {
      [SIGN_UP_DECISION_QUESTION_ID]: {
        type: "choice",
        instructions: prompt.instructions,
        criteria: Object.fromEntries(
          prompt.options.map(({ name: option, description }) => [option, description]),
        ),
      },
    },
  };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

const NO_ANSWER: Verdict = {
  kind: "no_answer",
  reason: "unknown_label",
  details: "no answer to the sign-up question",
};

/**
 * The answer's probability of refuse, read as production reads it: an answer with any probability
 * outside 0 to 1 is no answer; refuse, else one minus allow, else the choice; a refusal names
 * its status only.
 */
export function gatewayVerdictOf({ status, body }: { status: number; body: unknown }): Verdict {
  if (status < 200 || status >= 300) {
    return { kind: "no_answer", reason: "error", details: `gateway answered ${status}` };
  }
  const answer = recordOf(recordOf(recordOf(body)?.answers)?.[SIGN_UP_DECISION_QUESTION_ID]);
  if (!answer) return NO_ANSWER;
  const probabilities = recordOf(answer.probabilities);
  if (probabilities && !Object.values(probabilities).every(isProbability)) return NO_ANSWER;
  const { refuse, allow } = probabilities ?? {};
  let refuseProbability: number | undefined;
  if (isProbability(refuse)) refuseProbability = refuse;
  else if (isProbability(allow)) refuseProbability = 1 - allow;
  else if (answer.choice === "refuse" || answer.choice === "allow") {
    refuseProbability = answer.choice === "refuse" ? 1 : 0;
  }
  if (refuseProbability === undefined) return NO_ANSWER;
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
      headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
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
