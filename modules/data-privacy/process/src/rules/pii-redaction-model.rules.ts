import type { PiiLevel } from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

/** The per-organization switch that routes strict PII analysis to the model. */
export const PII_REDACTION_MODEL_FLAG = "release_pii_redaction_model_enabled";

/** The organizations whose model calls are recorded at a price of zero (ADR-201 decision 7). */
export const PII_REDACTION_MODEL_FREE_FLAG = "release_pii_redaction_model_free";

/** The organizations whose PII evaluators, guardrails and /v1/pii calls need a payer. */
export const PII_CHECKS_NEED_PAYER_FLAG = "release_pii_checks_need_payer";

/** The organizations whose PII evaluators, guardrails and /v1/pii calls skip the payer rules. */
export const PII_CHECKS_UNPAID_FLAG = "release_pii_checks_unpaid";

/** The financed organizations whose Strict check runs past the month's cap. */
export const PII_FINANCING_CAP_LIFTED_FLAG = "release_pii_financing_cap_lifted";

/** The organizations whose long strict spans are split across model calls (ADR-207 v3). */
export const PII_REDACTION_MODEL_SPLIT_FLAG = "release_pii_redaction_model_split_enabled";

/**
 * When a model call is aborted. The batch, or the split piece, is tried again (ADR-207 decision
 * 15) before it goes to Presidio, which then gets its own 60 s timer.
 */
export const PII_REDACTION_MODEL_TIMEOUT_MS = 50_000;

/** A call that carries a piece of a cut text: a redaction span's, or an evaluator check's. */
export type PieceCallContext = "split" | "check";

/** Which call to the one model endpoint this is: a whole batch or text, or a piece of a cut one. */
export type ModelCallContext = "single" | PieceCallContext;

/** What differs by context. */
type ModelCallRules = Readonly<{
  /** The calls a process runs at once; `null`: no limit. */
  slots: number | null;
  /** How many must fail in a row to open the context's breaker. */
  failuresToOpen: number;
  /** Whether a throttle is such a failure, as a timeout always is. */
  throttleCounts: boolean;
  /**
   * How long the open breaker keeps calls off the model; then one tries it alone. Longer than that
   * try's time cap, or a second one would start beside it.
   */
  coolDownMs: number;
}>;

/**
 * Every per-context rule (ADR-207 decisions 9 and 11, ADR-213 decision 4). A short batch skips an
 * open breaker; a span waits for it, so it opens for throttles too and leaves a full model's places
 * to short batches. A check's pieces share neither, so a guardrail never queues behind a span.
 */
export const MODEL_CALL_RULES: Readonly<Record<ModelCallContext, ModelCallRules>> = {
  single: { slots: null, failuresToOpen: 3, throttleCounts: false, coolDownMs: 60_000 },
  split: { slots: 8, failuresToOpen: 8, throttleCounts: true, coolDownMs: 60_000 },
  check: { slots: 40, failuresToOpen: 8, throttleCounts: false, coolDownMs: 60_000 },
};

/** How long a redaction span may wait for slots and run its split calls (ADR-207 decision 9). */
export const PII_REDACTION_MODEL_SPAN_DEADLINE_MS = 15 * 60_000;

/** How a call waits before it is sent again to a full model (ADR-207 decision 15). */
export type ThrottleWaits = Readonly<{
  /** The first wait, doubling each time; a jitter of up to once more. */
  firstMs: number;
  /** The longest of those waits, before its jitter. */
  longestMs: number;
}>;

/** The same waits for a short batch and for a piece of a long span. */
const REDACTION_THROTTLE_WAITS: ThrottleWaits = { firstMs: 1_000, longestMs: 15_000 };

/** A check has a caller waiting, often for 15 s at most, so its waits are shorter. */
const EVALUATION_THROTTLE_WAITS: ThrottleWaits = { firstMs: 250, longestMs: 4_000 };

/**
 * A call our own abort rejects holds its slot this long from its start: the model's 55 s + 5 s.
 */
export const PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS = 60_000;

/** How one caller's pieces are sent and meet a failure (ADR-207 decisions 9, 11 and 15). */
export type SplitRunRules = Readonly<{
  /** Whose slots and breaker its calls use. */
  context: PieceCallContext;
  /** The most calls of one text at once; `null`: as many as there are slots. */
  callsAtOnce: number | null;
  /**
   * How long after its caller's deadline cut a call, that call holds its slot; `null`: as long as
   * one our own cap cut, `PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS` from its start.
   */
  cutSlotHoldMs: number | null;
  /** How often a piece may be sent; a throttle uses up none of it. */
  triesPerPiece: number;
  /** How a throttled piece waits, until the run is over. */
  throttleWaits: ThrottleWaits;
  /** Whether a piece waits for an open breaker's next probe, or ends its run as `breaker_open`. */
  waitsForBreaker: boolean;
}>;

/**
 * Both wait out a full model until their deadline; an evaluator check does not wait for an open
 * breaker, as its caller is waiting. Callers with short deadlines cut many of its calls, so those
 * hold a slot for 5 s after the cut, what the slowest pieces take, and not for a minute.
 */
export const SPLIT_RUN_RULES: Readonly<Record<"redaction" | "evaluation", SplitRunRules>> = {
  redaction: {
    context: "split",
    callsAtOnce: null,
    cutSlotHoldMs: null,
    triesPerPiece: 3,
    throttleWaits: REDACTION_THROTTLE_WAITS,
    waitsForBreaker: true,
  },
  evaluation: {
    context: "check",
    callsAtOnce: 10,
    cutSlotHoldMs: 5_000,
    triesPerPiece: 2,
    throttleWaits: EVALUATION_THROTTLE_WAITS,
    waitsForBreaker: false,
  },
};

/** `totalMs` bounds all of a call's waits together. */
export type SingleThrottleWaits = ThrottleWaits & Readonly<{ totalMs: number }>;

/** How one caller's single call waits when throttled, which uses up none of its tries. */
export type SingleCallRules = Readonly<{ throttleWaits: SingleThrottleWaits }>;

/**
 * Both wait until the model has room (ADR-207 decision 15). A short redaction batch has no deadline
 * of its own, so its waits have a total; an evaluator check's end at its caller's deadline.
 */
export const SINGLE_CALL_RULES: Readonly<Record<"redaction" | "evaluation", SingleCallRules>> = {
  redaction: { throttleWaits: { ...REDACTION_THROTTLE_WAITS, totalMs: 2 * 60_000 } },
  evaluation: {
    throttleWaits: { ...EVALUATION_THROTTLE_WAITS, totalMs: Number.POSITIVE_INFINITY },
  },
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

/** `oversized` on a usage line whose batch held more than one call's 8,000 characters. */
export function oversizedOf(characters: number): { oversized?: true } {
  return characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS ? { oversized: true } : {};
}

/** A routed batch's usage line fields before its outcome is known. */
export function usageCallOf<Batch extends { characters: number }>(
  batch: Batch,
): Batch & { oversized?: true } {
  return { ...batch, ...oversizedOf(batch.characters) };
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

/** The same fields for a split run, whose pieces are tried again one by one, and its held calls. */
export function splitRetryFieldsOf<Reason extends string>(run: {
  retried: boolean;
  retryOutcome?: Reason;
  held?: number;
}): { retried?: true; retryOutcome?: Reason; heldCalls?: number } {
  const held = run.held ? { heldCalls: run.held } : {};
  if (!run.retried) return held;
  return run.retryOutcome === undefined
    ? { retried: true, ...held }
    : { retried: true, retryOutcome: run.retryOutcome, ...held };
}

/** One strict-analysis batch, as the redaction pass hands it to Presidio. */
export type ModelClearInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  /** The level in force (policy reconciled with the request); absent when none was resolved. */
  effectivePiiLevel?: PiiLevel | undefined;
  /** The project's policy could not be resolved, so its level is not known (not merely unset). */
  levelUnresolved?: true | undefined;
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** Per text, the listed field's key it is the whole value of, under a field rule. */
  fields?: readonly (string | undefined)[] | undefined;
  /** The record's trace and span, when it has them; its spend request id is derived from it. */
  recordKey?: string | undefined;
  /** Per text, its record's key, when one call holds several records: each is priced alone. */
  recordKeys?: readonly string[] | undefined;
};

/** Why the model did not clear a batch, for the tally of what Presidio reads instead. */
export type Unanswered = Readonly<{ unanswered: string }>;

/** A batch as the model cleared it, or why it stays on Presidio. */
export type ModelClearing = Readonly<{ texts: (string | null)[] }> | Unanswered;
