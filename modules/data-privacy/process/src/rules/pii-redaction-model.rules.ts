/** The organizations whose model calls are recorded at a price of zero (ADR-201 decision 7). */
export const PII_REDACTION_MODEL_FREE_FLAG = "release_pii_redaction_model_free";

/** How long one model call may take before it is aborted. A cold start can hit it. */
export const PII_REDACTION_MODEL_TIMEOUT_MS = 50_000;

/**
 * After a model call times out or is throttled, this process fails every routed batch at once for
 * this long, so the queue retries it later; then one batch tries the model again. Without it a
 * slow model costs every batch the full time cap, one after another.
 */
export const PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS = 2 * 60_000;

/**
 * The most one redaction step waits for the model, split slots included; then it fails and the
 * queue retries the event. Under the queue's own lease, so a slow step never runs twice at once.
 */
export const PII_REDACTION_STEP_DEADLINE_MS = 5 * 60_000;

/** The stable event name of the error line a failed redaction step leaves, alerted on. */
export const PII_MODEL_REDACTION_FAILED_EVENT = "pii_model_redaction_failed";

/** The stable event name of the error line a failed evaluator or guardrail check leaves. */
export const PII_MODEL_EVALUATION_FAILED_EVENT = "pii_model_evaluation_failed";

/**
 * Why a redaction step got no answer from the model. Each one fails the step: the event is
 * retried by its queue and, once its retries are spent, dead-lettered. Nothing is stored unmasked.
 */
export type PiiModelRedactionFailure =
  | "not_configured"
  | "not_licensed"
  | "not_accepted"
  | "no_project"
  | "routing_error"
  | "breaker_open"
  | "timeout"
  | "throttled"
  | "error"
  | "busy"
  | "unplaceable";

/** The error a failed redaction step throws: its name and reason only, never the text. */
export function piiModelRedactionFailure({
  reason,
}: {
  reason: PiiModelRedactionFailure;
}): Error & { reason: PiiModelRedactionFailure } {
  const error = Object.assign(new Error(`PII model redaction failed: ${reason}`), { reason });
  error.name = "PiiModelRedactionFailed";
  return error;
}

/** Which call to the one model endpoint this is: a whole batch, or a piece of a split span. */
export type ModelCallContext = "single" | "split";

/** What differs by context: the time a batch has, and the calls a process runs at once. */
type ModelCallRules = Readonly<{ budgetMs: number; slots: number | null }>;

/**
 * Every per-context rule (ADR-207 decision 9); each context also has its own breaker. Each call
 * has 50 s; split calls share the process's six slots, waiting in its queue for one.
 */
export const MODEL_CALL_RULES: Readonly<Record<ModelCallContext, ModelCallRules>> = {
  single: { budgetMs: PII_REDACTION_MODEL_TIMEOUT_MS, slots: null },
  split: { budgetMs: PII_REDACTION_MODEL_TIMEOUT_MS, slots: 6 },
};

/** A function ARN, optionally qualified by an alias or version; the region is the fourth field. */
const LAMBDA_FUNCTION_ARN =
  /^arn:aws[a-z-]*:lambda:([a-z0-9-]+):\d{12}:function:[\w-]+(?::[\w$-]+)?$/;

/** Where the model is reached, read from its one deployment setting. */
export type PiiRedactionModelTarget =
  | Readonly<{ kind: "lambda"; functionArn: string; region: string }>
  | Readonly<{ kind: "http"; endpoint: string }>
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "invalid"; reason: string }>;

/**
 * Reads PII_REDACTION_MODEL_ENDPOINT: an `arn:` value is the model's Lambda (alias) ARN, invoked
 * with the pod's role; anything else is its HTTP address; empty names no model.
 */
export function piiRedactionModelTargetOf(setting: string | undefined): PiiRedactionModelTarget {
  const value = setting?.trim();
  if (!value) return { kind: "none" };

  if (value.startsWith("arn:")) {
    const region = LAMBDA_FUNCTION_ARN.exec(value)?.[1];
    if (!region) {
      return {
        kind: "invalid",
        reason: "PII_REDACTION_MODEL_ENDPOINT is an ARN but not a Lambda function ARN",
      };
    }
    return { kind: "lambda", functionArn: value, region };
  }

  return { kind: "http", endpoint: value.replace(/\/+$/, "") };
}

/** All the characters one batch would send. */
export function batchCharactersOf(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + text.length, 0);
}

/** The failure's class name only: a refusal's message may quote the analysed text. */
export function failureName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** A timeout or a throttle means the model is unavailable now; anything else is a refusal. */
export function failureOutcomeOf(error: unknown): "timeout" | "throttled" | "error" {
  if (isTimeout(error)) return "timeout";
  if (isThrottled(error)) return "throttled";
  return "error";
}

/** An abort at the time cap: the Lambda SDK and fetch both name it AbortError. */
function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/** Lambda's own throttle, which the SDK names after the error code since it is not retried. */
function isThrottled(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TooManyRequestsException" || error.name === "ThrottlingException")
  );
}

/** A batch's texts and their spared flags, and the whole batch they came from. */
type NarrowableBatch = {
  texts: readonly string[];
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  batchTexts?: readonly string[] | undefined;
};

/** The batch narrowed to the texts at `pending`, keeping the whole batch for its price and id. */
export function narrowedToPending<T extends NarrowableBatch>({
  input,
  pending,
}: {
  input: T;
  pending: readonly number[];
}): T {
  if (pending.length === input.texts.length) return input;
  const spared = input.spareNamesAndPlaces;
  return {
    ...input,
    texts: pending.map((index) => input.texts[index] ?? ""),
    spareNamesAndPlaces: spared && pending.map((index) => spared[index] ?? false),
    batchTexts: input.texts,
  };
}

/** The message of the one usage line each model call leaves, batch or evaluator check. */
export const PII_REDACTION_MODEL_USAGE_MESSAGE = "PII redaction model call";
