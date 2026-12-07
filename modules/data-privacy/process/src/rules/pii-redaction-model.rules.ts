import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";

/** The per-organization switch that routes strict PII analysis to the model. */
export const PII_REDACTION_MODEL_FLAG = "release_pii_redaction_model_enabled";

/** The organizations whose model calls are recorded at a price of zero (ADR-201 decision 7). */
export const PII_REDACTION_MODEL_FREE_FLAG = "release_pii_redaction_model_free";

/** The organizations whose long strict spans are split across model calls (ADR-207 v3). */
export const PII_REDACTION_MODEL_SPLIT_FLAG = "release_pii_redaction_model_split_enabled";

/**
 * When a model call is aborted. The batch, or the split piece, is tried again (ADR-207 decision
 * 15) before it goes to Presidio, which then gets its own 60 s timer.
 */
export const PII_REDACTION_MODEL_TIMEOUT_MS = 50_000;

/** Which call to the one model endpoint this is: a whole batch, or a piece of a split span. */
export type ModelCallContext = "single" | "split";

/**
 * What differs by context. A split call counts as failed by a timeout or a throttle, a single call
 * by a timeout only.
 */
type ModelCallRules = Readonly<{
  /** The calls a process runs at once; `null`: no limit. */
  slots: number | null;
  /** How many must fail in a row to open the context's breaker. */
  failuresToOpen: number;
  /**
   * How long the open breaker keeps calls off the model; then one tries it alone. Longer than that
   * try's time cap, or a second one would start beside it.
   */
  coolDownMs: number;
}>;

/**
 * Every per-context rule (ADR-207 decisions 9 and 11). A short batch skips an open breaker and goes
 * to Presidio; a long span waits for it, so its stop is shorter, but long enough that short batches
 * get the places of a full model meanwhile.
 */
export const MODEL_CALL_RULES: Readonly<Record<ModelCallContext, ModelCallRules>> = {
  single: { slots: null, failuresToOpen: 1, coolDownMs: 2 * 60_000 },
  split: { slots: 8, failuresToOpen: 8, coolDownMs: 60_000 },
};

/** How long a redaction span may wait for slots and run its split calls (ADR-207 decision 9). */
export const PII_REDACTION_MODEL_SPAN_DEADLINE_MS = 15 * 60_000;

/** How a redaction call waits before it is sent again to a full model (ADR-207 decision 15). */
export type ThrottleWaits = Readonly<{
  /** The first wait, doubling each time; a jitter of up to once more. */
  firstMs: number;
  /** The longest of those waits, before its jitter. */
  longestMs: number;
}>;

/** The same waits for a short batch and for a piece of a long span. */
const REDACTION_THROTTLE_WAITS: ThrottleWaits = { firstMs: 1_000, longestMs: 15_000 };

/** How one caller's split calls meet a failure (ADR-207 decisions 11 and 15). */
export type SplitRunRules = Readonly<{
  triesPerPiece: number;
  /** A throttled piece waits and has used no try; `null`: it has used one and is sent at once. */
  throttleWaits: ThrottleWaits | null;
  /** Whether a piece waits for an open breaker's next probe, or ends its run as `breaker_open`. */
  waitsForBreaker: boolean;
}>;

/**
 * A redaction span has minutes, so it waits out a full model until its deadline; an evaluator
 * check has a caller waiting, so it gets the one retry a short check gets and no waits of ours.
 */
export const SPLIT_RUN_RULES: Readonly<Record<"redaction" | "evaluation", SplitRunRules>> = {
  redaction: { triesPerPiece: 3, throttleWaits: REDACTION_THROTTLE_WAITS, waitsForBreaker: true },
  evaluation: { triesPerPiece: 2, throttleWaits: null, waitsForBreaker: false },
};

/** A short batch has no deadline of its own, so `totalMs` bounds all of its waits together. */
export type SingleThrottleWaits = ThrottleWaits & Readonly<{ totalMs: number }>;

/** How one caller's single call meets a throttle; `null`: as any failure, by its one retry. */
export type SingleCallRules = Readonly<{ throttleWaits: SingleThrottleWaits | null }>;

/**
 * A short redaction batch has minutes, so it waits until the model has room (ADR-207 decision 15);
 * an evaluator check has a caller waiting, so it gets its one retry at once.
 */
export const SINGLE_CALL_RULES: Readonly<Record<"redaction" | "evaluation", SingleCallRules>> = {
  redaction: { throttleWaits: { ...REDACTION_THROTTLE_WAITS, totalMs: 2 * 60_000 } },
  evaluation: { throttleWaits: null },
};

/**
 * The wait before a call throttled `throttles` times is sent again: doubling up to `longestMs`,
 * then up to once more by `jitter` (0 to 1), so calls throttled together come back apart.
 */
export function throttleWaitMsOf({
  waits,
  throttles,
  jitter,
}: {
  waits: ThrottleWaits;
  throttles: number;
  jitter: number;
}): number {
  return Math.min(waits.firstMs * 2 ** (throttles - 1), waits.longestMs) * (1 + jitter);
}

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

/** Why one call to the model failed. */
export type ModelCallFailure = "timeout" | "throttled" | "error";

/** A timeout or a throttle means the model is unavailable now; anything else is a refusal. */
export function failureOutcomeOf(error: unknown): ModelCallFailure {
  if (isTimeout(error)) return "timeout";
  if (isThrottled(error)) return "throttled";
  return "error";
}

/**
 * What a failed single call says about the model: `unavailable` (it ran out of time), `throttled`
 * (full right now), `refusal` (any other model error), `late` (answered after the caller's
 * deadline, so healthy) or `unblamed` (the caller stopped it before it answered).
 */
export type AttemptVerdict = "unavailable" | "throttled" | "refusal" | "late" | "unblamed";

const VERDICTS: Readonly<Record<ModelCallFailure, AttemptVerdict>> = {
  timeout: "unavailable",
  throttled: "throttled",
  error: "refusal",
};

/** The verdict of a call the model itself failed. */
export function attemptVerdictOf(failure: ModelCallFailure): AttemptVerdict {
  return VERDICTS[failure];
}

/**
 * Which refusal an `error` fallback was, for its counter label, usage line and tally; never the
 * message. `malformed`: an answer the exchange could not read; `other`: nothing marked it.
 */
export type ModelErrorDetail =
  | "function_error"
  | "http_4xx"
  | "http_5xx"
  | "result_error"
  | "malformed"
  | "network"
  | "other";

/** Errors a channel or the analysis service marked with the refusal they were. */
const ERROR_DETAILS = new WeakMap<Error, ModelErrorDetail>();

/** The error, marked with the refusal it was; its class and message stay as thrown. */
export function withErrorDetail<E extends Error>({
  error,
  detail,
}: {
  error: E;
  detail: ModelErrorDetail;
}): E {
  ERROR_DETAILS.set(error, detail);
  return error;
}

/** The refusal an error was marked with; `malformed` for an unmarked exchange error. */
export function errorDetailOf(error: unknown): ModelErrorDetail {
  if (!(error instanceof Error)) return "other";
  const marked = ERROR_DETAILS.get(error);
  if (marked) return marked;
  return error instanceof LangevalsPiiDetectionError ? "malformed" : "other";
}

/** A non-2xx answer's status as its refusal; a 1xx or 3xx, which no route answers, is malformed. */
export function httpStatusDetailOf(status: number): ModelErrorDetail {
  if (status >= 500) return "http_5xx";
  return status >= 400 ? "http_4xx" : "malformed";
}

/**
 * A rejected invoke: an AWS service exception (access denied, not found, payload too large)
 * carries the status it was answered with; one without a status never reached the service.
 */
export function invokeFailureDetailOf(error: unknown): ModelErrorDetail {
  const metadata = error instanceof Error && "$metadata" in error ? error.$metadata : undefined;
  const status =
    typeof metadata === "object" && metadata !== null && "httpStatusCode" in metadata
      ? metadata.httpStatusCode
      : undefined;
  return typeof status === "number" ? httpStatusDetailOf(status) : "network";
}

/** Where the fallback counter's longer sizes part. Labels only: no routing limit is read here. */
const MEDIUM_BATCH_CHARACTERS = 32_000;
const LARGEST_BATCH_CHARACTERS = 110_000;

/** A batch's size as the fallback counter labels it: four values, so the series stay few. */
export type ModelBatchSize = "8k_or_less" | "8k_to_32k" | "32k_to_110k" | "over_110k";

export function batchSizeOf(characters: number): ModelBatchSize {
  if (characters <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS) return "8k_or_less";
  if (characters <= MEDIUM_BATCH_CHARACTERS) return "8k_to_32k";
  return characters <= LARGEST_BATCH_CHARACTERS ? "32k_to_110k" : "over_110k";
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

/** A usage line's retry fields: `retried`, and `retryOutcome`, why the last retry failed too. */
export function retryFieldsOf<Reason extends string>(tried: {
  retried: boolean;
  result: { kind: string; reason?: Reason };
}): { retried?: true; retryOutcome?: Reason } {
  if (!tried.retried) return {};
  const { result } = tried;
  if (result.kind !== "failed" || result.reason === undefined) return { retried: true };
  return { retried: true, retryOutcome: result.reason };
}

/** The same fields for a split run, whose pieces are tried again one by one. */
export function splitRetryFieldsOf<Reason extends string>(run: {
  retried: boolean;
  retryOutcome?: Reason;
}): { retried?: true; retryOutcome?: Reason } {
  if (!run.retried) return {};
  return run.retryOutcome === undefined
    ? { retried: true }
    : { retried: true, retryOutcome: run.retryOutcome };
}
