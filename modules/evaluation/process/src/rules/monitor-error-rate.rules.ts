/**
 * When an on-message monitor's runs are mostly errors.
 * Spec: modules/evaluation/specs/monitor-error-rate.feature
 */
import {
  type EvaluatorFailureCause,
  evaluatorFailureOf,
  redactSecretFragments,
} from "@langwatch/evaluation-contract";

/** The window the counts cover, and the bucket width they are kept in. */
export const MONITOR_ERROR_RATE_WINDOW_MS = 60 * 60 * 1000;
const MONITOR_ERROR_RATE_BUCKET_MS = 5 * 60 * 1000;
/** Fewer settled runs than this in the window never pause a monitor. */
const MONITOR_ERROR_RATE_MINIMUM_RUNS = 50;
/** Fewer settled runs than this never pause a monitor whose project setup refuses every run. */
const MONITOR_SETUP_ERROR_MINIMUM_RUNS = 10;
/** Causes that fail every run the same way until the project fixes them. */
const SETUP_ERROR_CAUSES: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_credential_invalid",
  "evaluator_model_disabled",
  "evaluator_hosted_models_off",
  "evaluator_langwatch_judge_off",
  "evaluator_langwatch_judge_not_set_up",
  "evaluator_model_retired",
  "evaluator_address_not_found",
  "evaluator_out_of_credit",
  "evaluator_free_evals_used_up",
  "evaluator_instant_evals_limit_reached",
  "evaluator_credits_used_up",
  "evaluator_gateway_budget_reached",
]);
/** The share of settled runs that must be errors. */
const MONITOR_ERROR_RATE_THRESHOLD = 0.9;
/** The longest error message the fact carries. */
export const MONITOR_ERROR_MESSAGE_MAX_LENGTH = 160;

export type MonitorRunOutcome = "processed" | "error" | "skipped";

/** The window's settled runs, how many errored, and how many of those were setup errors. */
export type MonitorErrorRateCounts = Readonly<{
  runs: number;
  errors: number;
  setupErrors?: number;
}>;

/** Whether an error's cause, or its text without one, is the project's to fix before any pass. */
export function isMonitorSetupError({
  error,
  cause,
}: {
  error?: string | null | undefined;
  cause?: EvaluatorFailureCause | undefined;
}): boolean {
  return !!error && SETUP_ERROR_CAUSES.has(cause ?? evaluatorFailureOf(error).cause);
}

/** Only runs LangWatch executes for an on-message monitor count; guardrails never pause. */
export function isCountedMonitorRun({
  executionMode,
  isGuardrail,
}: {
  executionMode: string;
  isGuardrail: boolean;
}): boolean {
  return executionMode === "ON_MESSAGE" && !isGuardrail;
}

/**
 * Whether the window's runs are mostly errors. When every error is a setup error (a refused
 * key, a disabled or retired model, no credit) 10 runs are enough, so a quiet project with a
 * broken key pauses within the hour; any other error in the window keeps the 50-run minimum.
 */
export function isMonitorErrorRateExceeded({
  runs,
  errors,
  setupErrors = 0,
}: MonitorErrorRateCounts): boolean {
  const onlySetupErrors = errors > 0 && setupErrors >= errors;
  const minimum = onlySetupErrors
    ? MONITOR_SETUP_ERROR_MINIMUM_RUNS
    : MONITOR_ERROR_RATE_MINIMUM_RUNS;
  return runs >= minimum && errors / runs >= MONITOR_ERROR_RATE_THRESHOLD;
}

/** The buckets the window reads, newest first, for an instant in epoch milliseconds. */
export function monitorErrorRateBuckets(now: number): number[] {
  const newest = Math.floor(now / MONITOR_ERROR_RATE_BUCKET_MS);
  const count = MONITOR_ERROR_RATE_WINDOW_MS / MONITOR_ERROR_RATE_BUCKET_MS;
  return Array.from({ length: count }, (_, index) => newest - index);
}

const REDACTIONS: readonly [RegExp, string][] = [
  [/(:\/\/)[^\s/:@]+:[^\s/@]+@/g, "$1[redacted]@"],
  [/\b(bearer|basic)\s+[\w.~+/=-]+/gi, "$1 [redacted]"],
  [
    /\b(api[_-]?key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
    "$1$2[redacted]",
  ],
  [/\b(sk|pk|rk|lw|key|AKIA)[-_][\w-]{8,}/g, "[redacted]"],
  [/\b[\w-]{40,}\b/g, "[redacted]"],
];

const NO_JSON = Symbol("no-json");

/** Parsed JSON when the text is a JSON object or array, else NO_JSON. */
function parsedJson(text: string): unknown {
  if (!/^[[{]/.test(text)) return NO_JSON;
  try {
    return JSON.parse(text);
  } catch {
    return NO_JSON;
  }
}

/** The `message` of a JSON error, or of the first entry of a JSON issue list, else "". */
function jsonMessage(parsed: unknown): string {
  const first: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  if (typeof first !== "object" || first === null || !("message" in first)) return "";
  return typeof first.message === "string" ? first.message.trim() : "";
}

/** One readable line: a JSON error's message (keeping any prefix), else the first line. */
function readableLine(message: string): string {
  const trimmed = message.trim();
  const jsonStart = trimmed.search(/[[{]/);
  if (jsonStart >= 0) {
    const parsed = parsedJson(trimmed.slice(jsonStart));
    if (parsed !== NO_JSON) {
      const prefix = trimmed.slice(0, jsonStart).trim();
      const inner = jsonMessage(parsed) || "Evaluator returned an error object";
      return prefix ? `${prefix} ${inner}` : inner;
    }
  }
  return trimmed.split(/\r?\n/).find((line) => line.trim()) ?? trimmed;
}

/**
 * An error message safe to count and to email: one readable line, secrets redacted, ids and
 * numbers folded so the same failure reads as one message, at most 160 characters.
 */
export function normalizeMonitorErrorMessage(message: string): string {
  let normalized = redactSecretFragments(readableLine(message));
  for (const [pattern, replacement] of REDACTIONS) {
    normalized = normalized.replace(pattern, replacement);
  }
  normalized = normalized
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b\d{5,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= MONITOR_ERROR_MESSAGE_MAX_LENGTH) return normalized;
  return `${normalized.slice(0, MONITOR_ERROR_MESSAGE_MAX_LENGTH - 3)}...`;
}
