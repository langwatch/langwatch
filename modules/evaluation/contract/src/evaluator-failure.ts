import { z } from "zod";

/**
 * Why an evaluator could not produce a verdict, as a caller acts on it. The provider's own
 * message stays out of anything an end user reads: a gateway block reason carries only the
 * hint, and an evaluate answer carries the message with every key-shaped string redacted.
 */
export const evaluatorFailureKindSchema = z.enum([
  "evaluator_credential_invalid",
  "evaluator_timeout",
  "evaluator_rate_limited",
  "evaluator_content_filtered",
  "evaluator_provider_unavailable",
  "evaluator_error",
]);
export type EvaluatorFailureKind = z.infer<typeof evaluatorFailureKindSchema>;

export type EvaluatorFailure = Readonly<{
  kind: EvaluatorFailureKind;
  /** What to do about it, safe to show anyone. */
  hint: string;
  /** The evaluator's own message with secrets redacted, for the project's own members. */
  message: string;
}>;

const REDACTED = "[redacted]";

/** Provider key shapes, and a key-like value after a label that names one. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // First, so a bearer value is redacted whole before a key-shaped prefix inside it.
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_\-*.]{4,}/g,
  /\bAIza[0-9A-Za-z_-]{10,}/g,
  /\b(?:gsk|xai|hf|ghp|gho|ghs|github_pat|glpat|lw)[_-][A-Za-z0-9_\-*.]{8,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{12,}/g,
  // Starts only where a run of token characters starts, so the scan stays linear.
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g,
];
const LABELLED_SECRET =
  /(?<![A-Za-z0-9])((?:api[_ -]?key|access[_ -]?key|secret|token|password|subscription[_ -]?key)\b[^:=\n]{0,24}?[:=]\s*\\?["']?)([^\s"'\\,;)]{4,})/gi;

/** A `key` query or JSON value, and the credentials of a Basic authorization header. */
const KEYED_SECRETS: readonly RegExp[] = [
  /([?&](?:api_?)?key=)([^\s"'&\\,;)]{4,})/gi,
  /("key"\s*:\s*\\?")([^\s"\\]{4,})/gi,
  /(authorization["']?\s*[:=]\s*["']?basic\s+)([A-Za-z0-9+/]+={0,2})/gi,
];

/** The text with every key-shaped string, and any value labelled as a key, replaced. */
export function redactSecretFragments(text: string): string {
  const unlabelled = SECRET_PATTERNS.reduce(
    (redacted, pattern) => redacted.replace(pattern, REDACTED),
    text,
  );

  return [LABELLED_SECRET, ...KEYED_SECRETS].reduce(
    (redacted, pattern) =>
      redacted.replace(pattern, (_match, label: string) => `${label}${REDACTED}`),
    unlabelled,
  );
}

const FAILURE_PATTERNS: readonly (readonly [EvaluatorFailureKind, RegExp])[] = [
  [
    "evaluator_credential_invalid",
    /invalid api key|incorrect api key|api key (?:not found|not set|is missing|missing|expired|is not valid|not valid|invalid)|api_key_invalid|no api key|missing api key|invalid[_ ]?(?:x-)?api[_ -]?key|unauthori[sz]ed|authentication|permission denied|access denied|invalid subscription key|credentials? (?:not found|missing|invalid|expired)|could not load credentials|\b401\b|\b403\b/,
  ],
  ["evaluator_content_filtered", /content filter|content_filter|content management policy/],
  ["evaluator_rate_limited", /rate limit|too many requests|quota|\b429\b/],
  ["evaluator_timeout", /timed out|timeout|deadline exceeded/],
  [
    "evaluator_provider_unavailable",
    /\b50[0234]\b|service unavailable|bad gateway|overloaded|connection refused|econnrefused|econnreset|socket hang up/,
  ],
];

const HINTS: Record<EvaluatorFailureKind, string> = {
  evaluator_credential_invalid:
    "The evaluator's model provider rejected its credentials. Check the provider's API key in Settings > Model Providers.",
  evaluator_timeout: "The evaluator did not answer in time. Try again, or use a faster model.",
  evaluator_rate_limited:
    "The evaluator's model provider is rate limiting this project. Try again shortly, or raise the provider's limits.",
  evaluator_content_filtered:
    "The evaluator's model provider refused the content with its content filter.",
  evaluator_provider_unavailable:
    "The evaluator's model provider is unavailable. Try again shortly.",
  evaluator_error: "The evaluator returned an error.",
};

/** The named failure an evaluator's error message reads as, with its message made safe. */
export function evaluatorFailureOf(details: string | null | undefined): EvaluatorFailure {
  const message = redactSecretFragments(details?.trim() ?? "");
  const lowered = message.toLowerCase();
  const kind =
    FAILURE_PATTERNS.find(([, pattern]) => pattern.test(lowered))?.[0] ?? "evaluator_error";

  return { kind, hint: HINTS[kind], message: message || HINTS.evaluator_error };
}

/** The text an evaluator error is stored and shown as: a named kind's hint, then the message. */
export function evaluatorErrorTextOf(details: string | null | undefined): string {
  const { kind, hint, message } = evaluatorFailureOf(details);
  if (kind === "evaluator_error" || message.startsWith(hint)) return message;

  return `${hint} ${message}`;
}

/**
 * An evaluator's result as returned or stored: an error carries its hint and no key text in its
 * details or traceback, a skip's reason has none either; a verdict's explanation is left alone.
 */
export function safeEvaluatorResult<
  Result extends { status: string; details?: string | null; traceback?: string[] },
>(result: Result): Result {
  if (result.status === "error") {
    return {
      ...result,
      details: evaluatorErrorTextOf(result.details),
      ...(result.traceback && { traceback: result.traceback.map(redactSecretFragments) }),
    };
  }
  if (result.status === "skipped") {
    return { ...result, details: redactedText(result.details ?? null) };
  }

  return result;
}

/** A thrown error as a log may hold it: its message and stack with no key text. */
export function redactedErrorOf(error: unknown): { message: string; stack?: string } {
  if (!(error instanceof Error)) {
    const message =
      typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
    return {
      message: redactSecretFragments(typeof message === "string" ? message : String(error)),
    };
  }

  return {
    message: redactSecretFragments(error.message),
    ...(error.stack && { stack: redactSecretFragments(error.stack) }),
  };
}

/**
 * A coarse RE2 match for text redactSecretFragments may change, for a ClickHouse sweep to find
 * stored rows to rewrite. It matches more than the redaction does, never less.
 */
export const SECRET_SHAPED_TEXT_RE2 =
  '(?i)(bearer|\\b(sk|pk|rk)-|aiza|\\b(gsk|xai|hf|ghp|gho|ghs|github_pat|glpat|lw)[_-]|akia|asia|eyj|api[_ -]?key|access[_ -]?key|secret|token|password|subscription[_ -]?key|[?&](api_?)?key=|"key"|authorization)';

/**
 * An evaluator's details as stored: an error's as its safe text, a skip's redacted, and a
 * verdict's explanation as it was written. Absent details stay absent.
 */
export function safeEvaluatorDetails<T extends string | null>({
  status,
  details,
}: {
  status: string;
  details: T;
}): T {
  if (details === null || status === "error") return safeEvaluatorError(details);
  return (status === "skipped" ? redactSecretFragments(details) : details) as T;
}

/** An evaluator error as stored: its safe text with the hint, or absent when there is none. */
export function safeEvaluatorError<T extends string | null>(error: T): T {
  return (error === null ? error : evaluatorErrorTextOf(error)) as T;
}

/** An optional stored text with its key-shaped strings redacted; an absent one stays absent. */
export function redactedText<T extends string | null>(text: T): T {
  return (text === null ? text : redactSecretFragments(text)) as T;
}
