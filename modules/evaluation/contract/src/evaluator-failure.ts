import {
  CODE_ENGINE_ERROR_TYPES,
  CODE_EVALUATOR_ERROR_TYPE,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  WORKFLOW_ERROR_TYPE,
} from "@langwatch/evaluator-contract";
import { z } from "zod";

/** The code a run stores when the judge refused an organization that pays, at the $1 limit. */
export const INSTANT_EVAL_LIMIT_REACHED_CODE = "instant_eval_limit_reached";

/** A judge on LangWatch Judge (preview) where the organization does not have it. */
export const LANGWATCH_JUDGE_OFF_CODE = "langwatch_judge_off";

/** LangWatch Judge (preview) is on for the organization, with no model set up for the question. */
export const LANGWATCH_JUDGE_NOT_SET_UP_CODE = "langwatch_judge_not_set_up";

/** A category judge whose saved answers all have a blank name. */
export const JUDGE_WITHOUT_ANSWERS_CODE = "judge_without_answers";

/**
 * Why an evaluator could not produce a verdict, as the evaluate API names it. It is the public
 * projection of `evaluatorFailureCauseSchema`, so its enum never grows under a generated SDK.
 * The provider's own message stays out of anything an end user reads.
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

/**
 * Every cause an evaluator failure is filed under, each with one plain hint. The one taxonomy
 * every reader shares: stored error text, error codes, monitor auto-pause and the API's `kind`.
 * Spec: modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
export const evaluatorFailureCauseSchema = z.enum([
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
  "evaluator_rate_limited",
  "evaluator_input_too_large",
  "evaluator_missing_field",
  "evaluator_output_format",
  "evaluator_no_verdict",
  "evaluator_content_filtered",
  "evaluator_timeout",
  "evaluator_provider_unavailable",
  "evaluator_internal_error",
  "evaluator_busy",
  "evaluator_cannot_run",
  "evaluator_not_found",
  "evaluator_trace_not_evaluatable",
  "evaluator_error",
]);
export type EvaluatorFailureCause = z.infer<typeof evaluatorFailureCauseSchema>;

export type EvaluatorFailure = Readonly<{
  /** The cause it is filed under. */
  cause: EvaluatorFailureCause;
  /** The cause as the evaluate API names it. */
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

type CauseRule = Readonly<{
  cause: EvaluatorFailureCause;
  kind: EvaluatorFailureKind;
  /** RE2 and JavaScript alike, over the lowercased message; the first rule that matches wins. */
  pattern: string;
  hint: string;
  /** One reason among several for its cause: only its own text is read as it. */
  isSpecific?: true;
}>;

/** A workflow evaluator's error on a server with no engine to run it. */
export const WORKFLOW_CANNOT_RUN_TEXT =
  "A workflow needs the NLP service, and this LangWatch server runs without it. Ask whoever runs the server to add the NLP service.";

const CAUSE_RULES: readonly CauseRule[] = [
  {
    // The code sandbox had no turn free, so the code never started.
    cause: "evaluator_busy",
    kind: "evaluator_error",
    pattern: "too many code evaluators are running at once",
    hint: "Too many code evaluators are running at once. Try again in a moment.",
  },
  {
    // A judge's model call goes to the NLP service, whose name is unset or known nowhere (ADR-292).
    cause: "evaluator_cannot_run",
    kind: "evaluator_error",
    pattern:
      "nlp service is needed for llm judges|nlp-engine-not-configured|cannot connect to api: getaddrinfo enotfound",
    hint: "The NLP service is needed for LLM judges, and this LangWatch server runs without it. Ask whoever runs the server to add the NLP service.",
  },
  {
    cause: "evaluator_cannot_run",
    kind: "evaluator_error",
    pattern: escapedForPattern(WORKFLOW_CANNOT_RUN_TEXT.toLowerCase()),
    hint: WORKFLOW_CANNOT_RUN_TEXT,
  },
  {
    // The gateway refused the provider's host; its log names the host and the setting.
    cause: "evaluator_cannot_run",
    kind: "evaluator_error",
    pattern: "does not allow the model provider's address|endpoint address is not allowed",
    hint: "This LangWatch server does not allow the address of the evaluator's model provider. Check the address first, then ask the server's administrator to allow it.",
  },
  ...Object.values(EXACT_CHECK_UNAVAILABLE_TEXTS).map((hint): CauseRule => ({
    cause: "evaluator_cannot_run",
    kind: "evaluator_error",
    pattern: escapedForPattern(hint.toLowerCase()),
    hint,
  })),
  {
    cause: "evaluator_input_too_large",
    kind: "evaluator_error",
    pattern:
      "input is too large|payload too large|entity too large|\\b413\\b|context length|context window|maximum context|too many tokens|prompt is too long|leaves no room",
    hint: "The text sent to the evaluator is too large for its model. Map a shorter field, or pick a model with a larger context window.",
  },
  {
    cause: "evaluator_missing_field",
    kind: "evaluator_error",
    pattern:
      " is required for .* evaluator|this trace has no |no content to evaluate|is empty or not mapped",
    hint: "A field the evaluator reads is empty or not mapped. Map it, or leave it out of the evaluator.",
  },
  {
    cause: "evaluator_output_format",
    kind: "evaluator_error",
    pattern: "input should be a valid string|str type expected|string_type",
    hint: "The evaluator expects text, but the mapped field holds structured data (a JSON object or list). Map a text field, or one value inside it.",
  },
  {
    cause: "evaluator_no_verdict",
    kind: "evaluator_error",
    pattern: "no verdict|without calling the|did not return a verdict",
    hint: "The judge model answered without a verdict. Pick a model that supports tool calls, or simplify the judge's prompt.",
  },
  {
    cause: "evaluator_not_found",
    kind: "evaluator_error",
    pattern: "evaluator[^.]* not found",
    hint: "The evaluator this online evaluation uses no longer exists. Pick another evaluator.",
  },
  {
    cause: "evaluator_trace_not_evaluatable",
    kind: "evaluator_error",
    pattern: "is not evaluatable",
    hint: "This trace has nothing the evaluator can read.",
  },
  {
    // LangWatch's hosted models, off or limited for the organization: no project setting lifts it.
    cause: "evaluator_hosted_models_off",
    kind: "evaluator_error",
    pattern:
      "instant_eval_hosted_(?:disabled|classifier_only)|hosted models are switched off for|is kept on langwatch instant",
    hint: "LangWatch's hosted models are switched off or limited for your organization. Use a model of your own for this evaluator, or contact LangWatch.",
  },
  {
    // LangWatch Judge (preview), saved on an evaluator and then turned off for the organization.
    cause: "evaluator_langwatch_judge_off",
    kind: "evaluator_error",
    pattern: `${LANGWATCH_JUDGE_OFF_CODE}|langwatch judge \\(preview\\) is not turned on`,
    hint: "LangWatch Judge (preview) is not turned on for your organization. Pick another model for this evaluator, or contact LangWatch.",
  },
  {
    cause: "evaluator_langwatch_judge_not_set_up",
    kind: "evaluator_error",
    pattern: `${LANGWATCH_JUDGE_NOT_SET_UP_CODE}|langwatch judge \\(preview\\) is not set up`,
    hint: "LangWatch Judge (preview) is not set up to answer this yet. Pick another model for this evaluator, or contact LangWatch.",
  },
  {
    // LangWatch's own judge: a free organization's Instant Evals allowance is spent (ADR-174).
    cause: "evaluator_free_evals_used_up",
    kind: "evaluator_error",
    pattern: "instant_eval_free_budget_exhausted|free instant evals budget is used up",
    hint: "Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.",
  },
  {
    // The $1 limit on an organization that pays: nothing tells it to upgrade (ADR-174 d. 19).
    cause: "evaluator_instant_evals_limit_reached",
    kind: "evaluator_error",
    pattern: `${INSTANT_EVAL_LIMIT_REACHED_CODE}|reached its instant evals limit`,
    hint: "Your organization reached its Instant Evals limit. Pick another model for this evaluator, or contact LangWatch to keep judging.",
  },
  {
    // The organization's prepaid credits for LangWatch's models, in the gateway's own words.
    cause: "evaluator_credits_used_up",
    kind: "evaluator_error",
    pattern:
      "credits_(?:exhausted|required)|paid from prepaid credits|organization's prepaid credits are used up",
    hint: "Your organization has no prepaid credits left for LangWatch models. Buy credits under Settings, Plan & billing to keep judging.",
  },
  {
    // A budget the organization set to block on its own AI Gateway, in the gateway's own words.
    cause: "evaluator_gateway_budget_reached",
    kind: "evaluator_error",
    pattern: "budget_exceeded|spending limit [^.]{0,120}has been reached",
    hint: "An AI Gateway budget that pays for this evaluator is used up. Raise it under AI Gateway, Budgets to keep judging.",
  },
  {
    cause: "evaluator_out_of_credit",
    kind: "evaluator_error",
    pattern:
      "insufficient_quota|exceeded your current quota|credit balance|credits? (?:are )?(?:exhausted|required)|budget (?:exceeded|exhausted)|payment required|\\b402\\b",
    hint: "The evaluator's model provider account is out of credit or over its budget. Add credit or raise the budget with the provider.",
  },
  {
    cause: "evaluator_model_disabled",
    kind: "evaluator_error",
    pattern:
      "provider \\S+ is not (?:configured|enabled)|is configured but disabled|no model configured|not in the models list|model provider is disabled|not enabled for this project|no provider on this key serves",
    hint: "The evaluator's model or its provider is not enabled for this project. Enable it in Settings > Model Providers, or pick another model for the evaluator.",
  },
  {
    // A bare 404, from any provider's address.
    cause: "evaluator_address_not_found",
    kind: "evaluator_error",
    pattern: "404 page not found|(?:^|: )not found$",
    hint: "Nothing was found at the address the evaluator's model was called on. Check the provider's address and the model's name in Settings > Model Providers.",
    isSpecific: true,
  },
  {
    // Azure's own words for a wrong endpoint, version or deployment.
    cause: "evaluator_address_not_found",
    kind: "evaluator_error",
    pattern: "resource not found|deploymentnotfound|api deployment [^.]{0,60}does not exist",
    hint: "Nothing was found at the address the evaluator's model was called on. Check the endpoint, the deployment name and the API version in Settings > Model Providers.",
  },
  {
    cause: "evaluator_model_retired",
    kind: "evaluator_error",
    pattern:
      "deprecated|does not exist|model_not_found|end of its life|decommissioned|no longer (?:available|supported)|notfounderror|model[^.]{0,60} not found|model identifier is invalid|invalid model\\b|(?:^|error: )model: \\S+$",
    hint: "The evaluator's model is retired or no longer exists at the provider. Pick a current model in the evaluator's settings.",
  },
  {
    // The gateway's own words for a provider saved without a key (`configProblemMessage`).
    cause: "evaluator_credential_invalid",
    kind: "evaluator_credential_invalid",
    pattern: "model provider has no api key saved",
    hint: "The evaluator's model provider has no API key saved. Add the API key in Settings > Model Providers.",
    isSpecific: true,
  },
  {
    cause: "evaluator_credential_invalid",
    kind: "evaluator_credential_invalid",
    pattern:
      "invalid api key|incorrect api key|api key (?:not found|not set|is missing|missing|expired|is not valid|not valid|invalid)|api_key_invalid|no api key|missing api key|invalid[_ ]?(?:x-)?api[_ -]?key|unauthori[sz]ed|authentication|permission denied|access denied|invalid subscription key|credentials? (?:not found|missing|invalid|expired)|could not load credentials|security token included in the request is invalid|signature we calculated does not match|not authorized to perform|access is denied|\\b401\\b|\\b403\\b",
    hint: "The evaluator's model provider rejected its credentials. Check the provider's API key in Settings > Model Providers.",
  },
  {
    cause: "evaluator_content_filtered",
    kind: "evaluator_content_filtered",
    pattern:
      "content filter|content_filter|content management policy|flagged as potentially violating",
    hint: "The evaluator's model provider refused the content with its content filter. Pick another model, or map a different field.",
  },
  {
    cause: "evaluator_rate_limited",
    kind: "evaluator_rate_limited",
    pattern: "rate limit|too many requests|quota|\\b429\\b",
    hint: "The evaluator's model provider is rate limiting this project. Try again shortly, or raise the provider's limits.",
  },
  {
    cause: "evaluator_timeout",
    kind: "evaluator_timeout",
    pattern: "timed out|timeout|deadline exceeded",
    hint: "The evaluator did not answer in time. Try again, or use a faster model.",
  },
  {
    cause: "evaluator_provider_unavailable",
    kind: "evaluator_provider_unavailable",
    pattern:
      "\\b50[234]\\b|service unavailable|bad gateway|overloaded|connection refused|econnrefused|econnreset|socket hang up|could not be reached|cannot be reached",
    hint: "The evaluator's model provider is unavailable. Try again shortly.",
  },
  {
    cause: "evaluator_internal_error",
    kind: "evaluator_error",
    pattern: "\\b500\\b|internal server error|unexpected response: invalid results",
    hint: "The evaluator failed on our side. Nothing in this project needs to change.",
  },
];

const FALLBACK_HINT = "The evaluator returned an error.";
const PLAIN_LINE_MAX_LENGTH = 200;
/** The log reference a judge failure ends with, kept so support can find the log line. */
const REFERENCE_SUFFIX = /\(reference [A-Za-z0-9_]+\)$/;
/** The fields a judge's refused verdict broke: names and schema rules only, never values. */
const SCHEMA_REFUSAL = /What the judge got wrong: .+?\.(?= \(reference |$)/;

function escapedForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Our own refusal of a run without a field; one of an online evaluation ends by saying so. */
const REQUIRED_FIELD =
  /^(\w{1,64}) is required for .+ evaluator(, map it in the online evaluation)?$/;
/** The sentence that names the field, as `missingFieldHintOf` writes it. */
const NAMED_FIELD_HINT =
  /^The evaluator needs "\w+", which is empty or not mapped\. Map it(?: in the online evaluation)?, or leave it out of the evaluator\.$/;

/** The hint with the field named, where the message names one: once written, it stays as it is. */
function missingFieldHintOf({ message, hint }: { message: string; hint: string }): string {
  if (NAMED_FIELD_HINT.test(message)) return message;
  const [, field, isOnline] = REQUIRED_FIELD.exec(message) ?? [];
  if (!field) return hint;
  const where = isOnline ? " in the online evaluation" : "";
  return `The evaluator needs "${field}", which is empty or not mapped. Map it${where}, or leave it out of the evaluator.`;
}

/** Each rule matches its own hint first, so a stored hint reads back as its cause. */
const COMPILED_RULES = CAUSE_RULES.map((rule) => ({
  ...rule,
  regex: new RegExp(`${escapedForPattern(rule.hint.toLowerCase())}|${rule.pattern}`),
}));

/** Each cause with the RE2 pattern a stored message is matched with, in matching order. */
export const EVALUATOR_FAILURE_CAUSE_PATTERNS: readonly (readonly [
  cause: EvaluatorFailureCause,
  pattern: string,
])[] = COMPILED_RULES.map(({ cause, regex }) => [cause, regex.source] as const);

/** The plain sentence a cause is shown as, safe for anyone to read. */
export function evaluatorFailureHintOf(cause: EvaluatorFailureCause): string {
  return (
    CAUSE_RULES.find((rule) => rule.cause === cause && !rule.isSpecific)?.hint ?? FALLBACK_HINT
  );
}

/**
 * The cause a published hint names, for a reader that gets the evaluate API's answer rather than
 * the result it was made from. Undefined when the answer carries no hint of ours.
 */
export function parseEvaluatorFailureHint(hint: unknown): EvaluatorFailureCause | undefined {
  if (hint === FALLBACK_HINT) return "evaluator_error";
  if (typeof hint === "string" && NAMED_FIELD_HINT.test(hint)) return "evaluator_missing_field";
  return CAUSE_RULES.find((rule) => rule.hint === hint)?.cause;
}

/** A JSON error's `message` (or `error.message`, or a list's first entry's); "" if none. */
function jsonMessageOf(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "";
  }
  const first: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  if (typeof first !== "object" || first === null) return "";
  const inner: unknown =
    "error" in first && typeof first.error === "object" && first.error !== null
      ? first.error
      : first;
  if (typeof inner !== "object" || inner === null) return "";
  let message: unknown = "message" in inner ? inner.message : undefined;
  if (message === undefined && "msg" in inner) message = inner.msg;
  return typeof message === "string" ? message.trim() : "";
}

/** A whole token naming an internal host; each token is read once, so long inputs stay linear. */
const INTERNAL_HOST = /^[\w-]+(?:\.[\w-]+)*\.(?:svc|internal|local|localhost|cluster)(?::\d+)?$/i;

const SCHEME_CHARACTER = /[a-z0-9+.-]/i;

/** A token with its address (`scheme://...` to the token's end) left out, else as it was. */
function withoutAddress(token: string): string {
  const separator = token.indexOf("://");
  if (separator < 0) return token;
  let start = separator;
  while (start > 0 && SCHEME_CHARACTER.test(token.charAt(start - 1))) start -= 1;
  while (start < separator && !/[a-z]/i.test(token.charAt(start))) start += 1;
  return start < separator ? `${token.slice(0, start)}[address]` : token;
}

/** A token naming an internal host becomes [host]; a trailing dot (DNS root, full stop) stays. */
function withoutInternalHost(token: string): string {
  let end = token.length;
  while (end > 0 && token.charAt(end - 1) === ".") end -= 1;
  return INTERNAL_HOST.test(token.slice(0, end)) ? `[host]${token.slice(end)}` : token;
}

/** Text with key text redacted and every address and internal host name left out. */
export function scrubbedErrorText(text: string): string {
  return redactSecretFragments(text)
    .replace(/[^\s"'<>)]+/g, withoutAddress)
    .replace(/[\w.-]+(?::\d+)?/g, withoutInternalHost);
}

/** One readable line of a raw message: a JSON error's message, else its first line, scrubbed. */
export function plainErrorLineOf(details: string | null | undefined): string {
  const trimmed = (details ?? "").trim();
  let line = trimmed.split(/\r?\n/).find((candidate) => candidate.trim()) ?? "";
  const jsonStart = trimmed.search(/[[{]/);
  if (jsonStart >= 0) {
    const inner = jsonMessageOf(trimmed.slice(jsonStart));
    if (inner) line = `${trimmed.slice(0, jsonStart).trim()} ${inner}`.trim();
  }
  const plain = scrubbedErrorText(line).replace(/\s+/g, " ").trim();
  return plain.length <= PLAIN_LINE_MAX_LENGTH
    ? plain
    : `${plain.slice(0, PLAIN_LINE_MAX_LENGTH - 3)}...`;
}

/** What a text naming its provider goes on with: a cause's hint, or the judge's own line. */
const NAMED_PROVIDER = new RegExp(
  `^([^:\\n]{2,40}: )(?:${[...CAUSE_RULES.map(({ hint }) => escapedForPattern(hint)), "The judge model ", "Instant Evals could not judge "].join("|")})`,
);

/** An evaluator's error text with the model provider that caused it named first, "" names none. */
export function providerErrorTextOf({
  provider,
  text,
}: {
  provider: string;
  text: string;
}): string {
  return provider ? `${provider}: ${text}` : text;
}

/** The causes of the `error_type`s our own engines and judges set where the run failed. */
const CAUSE_OF_ERROR_TYPE: ReadonlyMap<string, EvaluatorFailureCause> = new Map([
  ...Object.values(CODE_ENGINE_ERROR_TYPES).map((type) => [type, "evaluator_error"] as const),
  [CODE_ENGINE_ERROR_TYPES.timeout, "evaluator_timeout"],
  [CODE_ENGINE_ERROR_TYPES.busy, "evaluator_busy"],
  [CODE_EVALUATOR_ERROR_TYPE, "evaluator_error"],
  [EXACT_CHECK_ENGINE_UNAVAILABLE, "evaluator_cannot_run"],
  [WORKFLOW_ERROR_TYPE, "evaluator_error"],
  ["model_not_configured", "evaluator_model_disabled"],
  ["classifier_not_configured", "evaluator_model_disabled"],
  ["classifier_key_invalid", "evaluator_credential_invalid"],
  ["classifier_rate_limited", "evaluator_rate_limited"],
  ["classifier_hosted_limit_reached", "evaluator_internal_error"],
  ["classifier_provider_unavailable", "evaluator_provider_unavailable"],
  ["classifier_timed_out", "evaluator_timeout"],
  ["classifier_input_too_large", "evaluator_input_too_large"],
  ["classifier_failed", "evaluator_error"],
  ["query_cost_ceiling", "evaluator_error"],
  ["QueryResultUnreadable", "evaluator_error"],
  ["QueryResultColumnMissing", "evaluator_error"],
  ["QueryVariableMissing", "evaluator_error"],
  ["NATIVE_EVALUATOR_NOT_FOUND", "evaluator_error"],
  ["NATIVE_EVALUATOR_ERROR", "evaluator_error"],
  ["EvaluationTestError", "evaluator_error"],
  ["EvaluationTestTimedOut", "evaluator_error"],
  ["EvaluationTestTraceTooLarge", "evaluator_error"],
  ["pii_model_not_configured", "evaluator_error"],
  ["pii_model_busy", "evaluator_error"],
  ["pii_model_breaker_open", "evaluator_error"],
  ["pii_model_timeout", "evaluator_error"],
  ["pii_model_throttled", "evaluator_error"],
  ["pii_model_error", "evaluator_error"],
  ["pii_model_routing_error", "evaluator_error"],
  ["instant_eval_project_unknown", "evaluator_error"],
  ["instant_eval_hosted_disabled", "evaluator_hosted_models_off"],
  ["instant_eval_hosted_classifier_only", "evaluator_hosted_models_off"],
  ["instant_eval_hosted_unreadable", "evaluator_error"],
  [JUDGE_WITHOUT_ANSWERS_CODE, "evaluator_error"],
  [LANGWATCH_JUDGE_OFF_CODE, "evaluator_langwatch_judge_off"],
  [LANGWATCH_JUDGE_NOT_SET_UP_CODE, "evaluator_langwatch_judge_not_set_up"],
  ["instant_eval_free_budget_exhausted", "evaluator_free_evals_used_up"],
  [INSTANT_EVAL_LIMIT_REACHED_CODE, "evaluator_instant_evals_limit_reached"],
]);

/** A cause as a run's `Reason` stores it; undefined for a judge's reason code or none. */
export function parseEvaluatorFailureCause(
  reason: string | null | undefined,
): EvaluatorFailureCause | undefined {
  const parsed = evaluatorFailureCauseSchema.safeParse(reason);
  return parsed.success ? parsed.data : undefined;
}

/** What an evaluator's errored result says about its failure. */
type ErroredResult = Readonly<{
  details?: string | null | undefined;
  error_type?: string | null | undefined;
  /** The cause, when the place that failed set it on the result itself. */
  reason?: string | null | undefined;
}>;

/**
 * The cause the place that failed set on a result. Undefined for langevals and provider errors,
 * whose text is all there is to read a cause from.
 */
export function deriveEvaluatorResultCause(
  result: ErroredResult,
): EvaluatorFailureCause | undefined {
  return (
    parseEvaluatorFailureCause(result.reason) ?? CAUSE_OF_ERROR_TYPE.get(result.error_type ?? "")
  );
}

/** An errored result's named failure: by the cause set where it failed, else by its text. */
export function evaluatorResultFailureOf(result: ErroredResult): EvaluatorFailure {
  return evaluatorFailureOf(result.details, { cause: deriveEvaluatorResultCause(result) });
}

/** An errored result's text as stored and shown; a customer's own message is never matched. */
export function evaluatorResultErrorTextOf(result: ErroredResult): string {
  return evaluatorErrorTextOf(result.details, { cause: deriveEvaluatorResultCause(result) });
}

/**
 * The cause a run stores as its `Reason`: the known one, else the one its text names. Text that
 * names none stores nothing, so the run reads by its text as it always did.
 */
export function deriveStoredFailureCause({
  details,
  cause,
}: {
  details: string | null | undefined;
  cause: EvaluatorFailureCause | undefined;
}): EvaluatorFailureCause | undefined {
  if (cause) return cause;
  const read = evaluatorFailureOf(details).cause;
  return read === "evaluator_error" ? undefined : read;
}

/** How a failure is read when the place that failed named its cause: its text is not matched. */
type KnownCause = Readonly<{ cause?: EvaluatorFailureCause | undefined }>;

function deriveCauseRule(text: string): (typeof COMPILED_RULES)[number] | undefined {
  const lowered = text.toLowerCase();
  return COMPILED_RULES.find(({ regex }) => regex.test(lowered));
}

/** The cause's rule, by the text where a cause has a hint for each thing that can be missing. */
function deriveRuleOfCause({
  cause,
  message,
}: {
  cause: EvaluatorFailureCause;
  message: string;
}): (typeof COMPILED_RULES)[number] | undefined {
  const rules = COMPILED_RULES.filter((rule) => rule.cause === cause);
  return (
    rules.find(({ regex }) => regex.test(message.toLowerCase())) ??
    rules.find((rule) => !rule.isSpecific)
  );
}

/** The named failure of an error message, with its message made safe. */
export function evaluatorFailureOf(
  details: string | null | undefined,
  { cause: known }: KnownCause = {},
): EvaluatorFailure {
  const message = redactSecretFragments(details?.trim() ?? "");
  const rule = known
    ? deriveRuleOfCause({ cause: known, message })
    : // The extracted line can name a cause the raw text hid (an escaped newline inside JSON).
      (deriveCauseRule(message) ?? deriveCauseRule(plainErrorLineOf(details)));
  if (!rule) {
    return {
      cause: "evaluator_error",
      kind: "evaluator_error",
      hint: FALLBACK_HINT,
      message: message || FALLBACK_HINT,
    };
  }

  const { cause, kind } = rule;
  const hint =
    cause === "evaluator_missing_field" ? missingFieldHintOf({ message, ...rule }) : rule.hint;
  return { cause, kind, hint, message: message || hint };
}

/**
 * The text an evaluator error is stored and shown as: a named cause's plain hint, else one plain
 * line of the evaluator's own message. Never the raw exception; applying it twice changes nothing.
 */
export function evaluatorErrorTextOf(
  details: string | null | undefined,
  known: KnownCause = {},
): string {
  const { cause, hint: plainHint, message } = evaluatorFailureOf(details, known);
  const provider = NAMED_PROVIDER.exec(message)?.[1] ?? "";
  const hint = `${provider}${plainHint}`;
  const reference = REFERENCE_SUFFIX.exec(details?.trim() ?? "")?.[0];
  if (cause !== "evaluator_error") {
    const refusal =
      cause === "evaluator_no_verdict" ? SCHEMA_REFUSAL.exec(details ?? "")?.[0] : undefined;
    return [hint, refusal, reference].filter(Boolean).join(" ");
  }
  // The provider's name comes on top of the length a line may have, so it never cuts the end.
  const line = provider
    ? `${provider}${plainErrorLineOf(message.slice(provider.length))}`
    : plainErrorLineOf(details);
  return line || FALLBACK_HINT;
}

/**
 * An evaluator's result as returned or stored: an error carries its plain text and a scrubbed
 * traceback, a skip's reason has no key text; a verdict's explanation is left alone.
 */
export function safeEvaluatorResult<
  Result extends {
    status: string;
    details?: string | null;
    error_type?: string;
    traceback?: string[];
  },
>(result: Result): Result {
  if (result.status === "error") {
    return {
      ...result,
      details: evaluatorResultErrorTextOf(result),
      ...(result.traceback && { traceback: result.traceback.map(scrubbedErrorText) }),
    };
  }
  if (result.status === "skipped") {
    return { ...result, details: redactedText(result.details ?? null) };
  }

  return result;
}

/** Whether an error's text holds a key, so a log line must not carry it. */
export function holdsKeyText(text: string): boolean {
  return redactSecretFragments(text) !== text;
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
  cause,
}: {
  status: string;
  details: T;
  /** The cause, when the place that failed set it. */
  cause?: EvaluatorFailureCause | undefined;
}): T {
  if (details === null || status === "error") return safeEvaluatorError(details, { cause });
  return (status === "skipped" ? redactSecretFragments(details) : details) as T;
}

/** An evaluator error as stored: its plain text, or absent when there is none. */
export function safeEvaluatorError<T extends string | null>(error: T, known: KnownCause = {}): T {
  return (error === null ? error : evaluatorErrorTextOf(error, known)) as T;
}

/** An optional stored text with its key-shaped strings redacted; an absent one stays absent. */
export function redactedText<T extends string | null>(text: T): T {
  return (text === null ? text : redactSecretFragments(text)) as T;
}
