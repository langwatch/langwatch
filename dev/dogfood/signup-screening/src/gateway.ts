import type { Verdict } from "./decision.ts";
/**
 * The production candidate's route (ADR-223 v22): OpenAI's Decisions API asked through our own AI
 * gateway, on the eval's own virtual key, in the body production sends. The answer's probability
 * of refuse is read at full precision, as production reads it.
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

/** The gateway's Decisions route and the eval key, or null when no candidate asks through it. */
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
  return { endpoint: `${origin}/v1/decisions`, apiKey };
}

/** The Decisions body: the model, the row's text as production builds it, one named choice. */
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
    input: signUpDecisionTextOf({ door, email, name, companyName }),
    questions: [
      {
        type: "choice",
        name: SIGN_UP_DECISION_QUESTION_ID,
        instructions: prompt.instructions,
        choices: prompt.options.map(({ name: option, description }) => ({
          value: option,
          description,
        })),
      },
    ],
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

/** The named answer to the sign-up question; as in production, one ill-typed entry spoils all. */
function answerOf(body: unknown): Record<string, unknown> | undefined {
  const answers = recordOf(body)?.answers;
  if (!Array.isArray(answers)) return undefined;
  const entries = answers.map(recordOf);
  if (!entries.every(isWellTypedAnswer)) return undefined;
  return entries.find(
    (answer) => answer?.name === SIGN_UP_DECISION_QUESTION_ID && answer.type !== "refusal",
  );
}

/** Production's answer schema: a string type, and each optional field of its declared type. */
function isWellTypedAnswer(answer: Record<string, unknown> | undefined): boolean {
  if (!answer || typeof answer.type !== "string") return false;
  const optional = (value: unknown, ...types: string[]) =>
    value === undefined || types.includes(typeof value);
  return (
    optional(answer.name, "string") &&
    optional(answer.probability, "number") &&
    optional(answer.score, "number") &&
    optional(answer.confidence, "number") &&
    optional(answer.choice, "string", "number", "boolean")
  );
}

/** The list of `{ value, probability }` as a map by value; a malformed entry spoils the answer. */
function probabilitiesOf(value: unknown): Record<string, unknown> | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return "invalid";
  const entries: [string, unknown][] = [];
  for (const entry of value) {
    const record = recordOf(entry);
    if (!record || typeof record.value !== "string") return "invalid";
    entries.push([record.value, record.probability]);
  }
  return Object.fromEntries(entries);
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
  const answer = answerOf(body);
  if (!answer) return NO_ANSWER;
  const probabilities = probabilitiesOf(answer.probabilities);
  if (probabilities === "invalid") return NO_ANSWER;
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
