/**
 * A guardrail call over REST or an SDK while its project fails closed (ADR-282): the body it may
 * send, the variables its evaluator reads, and the answer of a call that judged nothing.
 * @see modules/evaluation/specs/guardrail-api.feature
 */
import {
  type EvaluationDispatchData,
  type EvaluatorFailureCause,
  getEvaluatorDataForParams,
  GUARDRAIL_CONVERSATION_VARIABLE,
  type GuardrailConversation,
  passesEvaluatorDataThrough,
  type StoredResultsEngine,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorTypes,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  QUERY_EVALUATOR_TYPE,
  type SingleEvaluationResult,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";

import { sendsImage } from "./evaluation-llm-judge-call.rules.ts";
import { instantEvalJudgeOf } from "./instant-eval-judge-dispatch.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** The longest a guardrail call waits before it answers, whatever its evaluator is doing. */
export const GUARDRAIL_DEADLINE_MS = 30_000;

/** When the evaluator is stopped, so that its error is still recorded and answered in time. */
export const GUARDRAIL_JUDGE_DEADLINE_MS = 28_000;

/** How long a verdict waits for its record; after that it is answered and recorded behind it. */
export const GUARDRAIL_RECORD_WAIT_MS = 1_000;

/** How long the call waits to learn its project's flag; one that cannot be read reads as off. */
export const GUARDRAIL_FLAG_WAIT_MS = 2_000;

const LLM_JUDGES: ReadonlySet<string> = new Set([
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
]);

/** The call's own fields; every other key of a body without `data` is a variable. */
const CALL_FIELDS: ReadonlySet<string> = new Set([
  "trace_id",
  "span_id",
  "evaluation_id",
  "evaluator_id",
  "name",
  "settings",
  "as_guardrail",
  "thread_id",
]);

/** Keys the Python SDK adds to `data` itself: they are not content to judge. */
const SDK_DATA_FIELDS: ReadonlySet<string> = new Set(["trace_id", "span_id"]);

type Fields = Record<string, unknown>;

/** The body with its variables under `data`, for a caller that sends them at the top level. */
export function guardrailBodyOf(body: Fields): Fields {
  if (body.data !== undefined && body.data !== null) return body;
  const call: Fields = {};
  const data: Fields = {};
  for (const [name, value] of Object.entries(body)) {
    if (name === "data") continue;
    (CALL_FIELDS.has(name) ? call : data)[name] = value;
  }

  return { ...call, data };
}

/** Nothing to read: no value, blank text, or a list or object that holds only such values. */
function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (typeof value !== "object") return false;

  return Object.values(value).every(isBlank);
}

/** The text a judge is asked with: its messages when it is written as messages, else its prompt. */
function judgeTextOf(settings: Fields | undefined): string {
  const messages: unknown[] = Array.isArray(settings?.messages) ? settings.messages : [];
  const texts = messages
    .map((message) => (message as { content?: unknown } | null)?.content)
    .filter((content): content is string => typeof content === "string" && !isBlank(content));
  if (texts.length > 0) return texts.join("\n");

  return typeof settings?.prompt === "string" ? settings.prompt : "";
}

/** Which engine keeps the evaluation off live requests, or null when it can judge one. */
export function deriveStoredResultsEngine({
  checkType,
  level,
}: {
  checkType: string;
  level?: string | undefined;
}): StoredResultsEngine | null {
  if (checkType === QUERY_EVALUATOR_TYPE) return "deterministic";
  if (checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE) return "topic_clustering";
  return level === "batch" ? "batch" : null;
}

/** Whether a built-in evaluator takes the conversation as a list of turns, not as text. */
function takesTurns(checkType: string): boolean {
  const definition = AVAILABLE_EVALUATORS[checkType as EvaluatorTypes];
  const fields: readonly string[] = [
    ...(definition?.requiredFields ?? []),
    ...(definition?.optionalFields ?? []),
  ];

  return fields.includes(GUARDRAIL_CONVERSATION_VARIABLE);
}

/** Whether a call that names a thread needs it read: a value the caller sends always wins. */
export function readsStoredConversation({
  checkType,
  sent,
  requiredFields,
}: {
  checkType: string;
  sent: Fields;
  requiredFields: readonly string[];
}): boolean {
  if (sent[GUARDRAIL_CONVERSATION_VARIABLE] != null) return false;

  return (
    !passesEvaluatorDataThrough(checkType) ||
    requiredFields.includes(GUARDRAIL_CONVERSATION_VARIABLE)
  );
}

/** The fields sent, with the stored conversation in the shape this evaluator reads. */
export function withStoredConversation({
  checkType,
  sent,
  conversation,
}: {
  checkType: string;
  sent: Fields;
  conversation: GuardrailConversation;
}): Fields {
  const value = takesTurns(checkType) ? conversation.turns : conversation.transcript;

  return { ...sent, [GUARDRAIL_CONVERSATION_VARIABLE]: value };
}

/**
 * The variables the evaluator reads that the call did not send: a declared or required field, a
 * name in the judge's prompt, or any content at all for a judge and PII detection. An empty
 * conversation counts as sent only beside other content: the thread's first message.
 */
export function findMissingGuardrailVariables({
  checkType,
  sent,
  requiredFields,
  settings,
}: {
  checkType: string;
  sent: Fields;
  requiredFields: readonly string[];
  settings: Fields | undefined;
}): string[] {
  const content = Object.keys(sent).filter(
    (name) => !SDK_DATA_FIELDS.has(name) && !isBlank(sent[name]),
  );
  const mayStartEmpty = content.length > 0 && !takesTurns(checkType);
  const has = (name: string): boolean =>
    sent[name] !== undefined &&
    sent[name] !== null &&
    (name !== GUARDRAIL_CONVERSATION_VARIABLE || mayStartEmpty || !isBlank(sent[name]));
  const isJudge = LLM_JUDGES.has(checkType);
  const named = isJudge ? promptVariablesOf(judgeTextOf(settings)) : [];
  const missing = [...new Set([...requiredFields, ...named])].filter((name) => !has(name));
  if (missing.length > 0) return missing;
  if (checkType === PII_DETECTION_EVALUATOR && isBlank(sent.input) && isBlank(sent.output)) {
    return ["input"];
  }

  if (!isJudge || content.length > 0) return [];

  return [
    sent[GUARDRAIL_CONVERSATION_VARIABLE] == null ? "input" : GUARDRAIL_CONVERSATION_VARIABLE,
  ];
}

/** What a judge reads as the conversation of a thread that starts with this request. */
const NO_EARLIER_MESSAGES = "(no earlier messages in this conversation)";

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/** The evaluator's data; a judge also gets every other field sent, for its prompt to name. */
export function guardrailDataOf({
  checkType,
  sent,
  settings,
}: {
  checkType: string;
  sent: Fields;
  settings?: Fields | undefined;
}): EvaluationDispatchData {
  const { [GUARDRAIL_CONVERSATION_VARIABLE]: conversation, ...others } = sent;
  if (LLM_JUDGES.has(checkType)) {
    return judgeDataOf({ checkType, conversation, others, settings });
  }
  const isUnread = typeof conversation === "string" && !takesTurns(checkType);

  return getEvaluatorDataForParams(
    checkType,
    isUnread && !passesEvaluatorDataThrough(checkType) ? others : sent,
  );
}

/**
 * A judge's data. A decision reads its variables beside its own fields. For the others, what no
 * placeholder can carry joins the contexts: a conversation the prompt does not name, and every
 * named variable when the content is an image, which langevals judges.
 */
function judgeDataOf({
  checkType,
  conversation,
  others,
  settings,
}: {
  checkType: string;
  conversation: unknown;
  others: Fields;
  settings: Fields | undefined;
}): EvaluationDispatchData {
  const read = getEvaluatorDataForParams(checkType, others);
  if (read.type !== "default") return read;
  const named = new Set(promptVariablesOf(judgeTextOf(settings)));
  const values = Object.fromEntries(
    Object.entries({
      ...read.placeholders,
      ...(conversation === undefined || conversation === null
        ? {}
        : {
            [GUARDRAIL_CONVERSATION_VARIABLE]: isBlank(conversation)
              ? NO_EARLIER_MESSAGES
              : textOf(conversation),
          }),
    }).filter(([name]) => !SDK_DATA_FIELDS.has(name) || named.has(name)),
  );
  if (instantEvalJudgeOf({ evaluatorType: checkType, settings }).kind === "instant_eval") {
    return { type: "default", data: { ...read.data, ...values } };
  }
  const isImage = sendsImage(read.data);
  const joined = Object.entries(values).filter(([name]) =>
    named.has(name) ? isImage : name === GUARDRAIL_CONVERSATION_VARIABLE,
  );
  const contexts = [
    ...(toLangevalsContexts(read.data.contexts) ?? []),
    ...joined.map(([name, value]) => `## ${name}\n${textOf(value)}`),
  ];

  return {
    type: "default",
    data: joined.length === 0 ? read.data : { ...read.data, contexts: JSON.stringify(contexts) },
    placeholders: values,
    judgesPlaceholders: true,
  };
}

export const GUARDRAIL_TIMED_OUT = `The evaluator did not answer within ${GUARDRAIL_JUDGE_DEADLINE_MS / 1000} seconds, so the guardrail did not pass.`;

/** Why a guardrail did not pass when its evaluator skipped and gave no reason. */
export const GUARDRAIL_SKIPPED =
  "The evaluator skipped this content, so the guardrail did not pass.";

/** The result of an evaluator stopped at its deadline. */
export function guardrailTimeoutResult(): SingleEvaluationResult & {
  reason: EvaluatorFailureCause;
} {
  return {
    status: "error",
    error_type: "GUARDRAIL_DEADLINE",
    details: GUARDRAIL_TIMED_OUT,
    traceback: [],
    reason: "evaluator_timeout",
  };
}

type GuardrailNotJudgedBody = Readonly<{
  status: "error";
  error_type: "EVALUATOR_ERROR";
  kind: "evaluator_error" | "evaluator_timeout";
  code: string;
  details: string;
  meta?: unknown;
  passed: false;
}>;

/** The answer of a guardrail that judged nothing: never a pass, and always with its reason. */
export function guardrailNotJudgedBody({
  code,
  details,
  kind = "evaluator_error",
  meta,
}: {
  code: string;
  details: string;
  kind?: "evaluator_error" | "evaluator_timeout";
  meta?: unknown;
}): GuardrailNotJudgedBody {
  return {
    status: "error",
    error_type: "EVALUATOR_ERROR",
    kind,
    code,
    details,
    ...(meta === undefined ? {} : { meta }),
    passed: false,
  };
}
