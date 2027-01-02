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
  type GuardrailCheckDirection,
  type GuardrailConversation,
  type GuardrailConversationInput,
  passesEvaluatorDataThrough,
  type StoredResultsEngine,
} from "@langwatch/evaluation-contract";
import {
  findEvaluatorDefinitions,
  judgeTextOf,
  promptVariablesOf,
  QUERY_EVALUATOR_TYPE,
  settledPromptOf,
  type SingleEvaluationResult,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";

import { instantEvalJudgeOf } from "./instant-eval-judge-dispatch.rules.ts";
import { hasPromptValue } from "./judge-prompt-conditions.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** The longest a guardrail call waits before it answers, whatever its evaluator is doing. */
export const GUARDRAIL_DEADLINE_MS = 30_000;

/** When the evaluator is stopped, so that its error is still recorded and answered in time. */
export const GUARDRAIL_JUDGE_DEADLINE_MS = 28_000;

/** How long a verdict waits for its record; after that it is answered and recorded behind it. */
export const GUARDRAIL_RECORD_WAIT_MS = 1_000;

/** How long a verdict's record waits for its cost; after that it is recorded without one. */
export const GUARDRAIL_COST_WAIT_MS = 10_000;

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
  const [definition] = findEvaluatorDefinitions(checkType);
  const fields: readonly string[] = [
    ...(definition?.requiredFields ?? []),
    ...(definition?.optionalFields ?? []),
  ];

  return fields.includes(GUARDRAIL_CONVERSATION_VARIABLE);
}

/** Which form of a stored conversation the evaluator reads. */
export function conversationFormOf(checkType: string): GuardrailConversationInput["reads"] {
  return takesTurns(checkType) ? "turns" : "transcript";
}

/** Whether the evaluator reads the thread the call names: a value the caller sends always wins. */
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
    LLM_JUDGES.has(checkType) ||
    takesTurns(checkType) ||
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
  const value = conversation[conversationFormOf(checkType)];

  return { ...sent, [GUARDRAIL_CONVERSATION_VARIABLE]: value };
}

/** The fields of a built-in evaluator that needs one of them, whichever the call sends. */
function anyOfFieldsOf(checkType: string): readonly string[] {
  const [definition] = findEvaluatorDefinitions(checkType);

  return definition?.requiredFields.length === 0 ? definition.optionalFields : [];
}

/** The field to send to an evaluator that needs any one of its fields; none when one was sent. */
function findMissingAnyOfField({ checkType, sent }: { checkType: string; sent: Fields }): string[] {
  const fields = anyOfFieldsOf(checkType);
  if (fields.some((name) => !isBlank(sent[name]))) return [];

  return fields.includes("input") ? ["input"] : fields.slice(0, 1);
}

/**
 * Whether a judge has something to read: each name of its prompt may be missing alone, but not
 * every one of them with no input or output beside.
 */
function hasTextToJudge({
  settings,
  sent,
}: {
  settings: Fields | undefined;
  sent: Fields;
}): boolean {
  const named = promptVariablesOf(judgeTextOf(settings));
  return named.length === 0 || [...named, "input", "output"].some((name) => !isBlank(sent[name]));
}

/**
 * The variables the evaluator reads that the call did not send: a declared or required field, a
 * name in the judge's prompt, or any content at all for an evaluator that requires no field. An
 * empty conversation counts as sent only beside other content: the thread's first message.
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
    Object.hasOwn(sent, name) &&
    sent[name] !== undefined &&
    sent[name] !== null &&
    (name !== GUARDRAIL_CONVERSATION_VARIABLE || mayStartEmpty || !isBlank(sent[name]));
  const isJudge = LLM_JUDGES.has(checkType);
  // A thread's first message is told that nothing came before it, so its conversation has a value.
  const hasValue = (name: string): boolean =>
    name === GUARDRAIL_CONVERSATION_VARIABLE && isBlank(sent[name])
      ? has(name)
      : hasPromptValue({ name, data: sent });
  const read = settledPromptOf({ prompt: judgeTextOf(settings), hasValue });
  const named = isJudge ? promptVariablesOf(read) : [];
  const missing = [...new Set([...requiredFields, ...named])].filter((name) => !has(name));
  if (missing.length > 0) return missing;
  if (!isJudge) return findMissingAnyOfField({ checkType, sent });
  if (content.length > 0 && hasTextToJudge({ settings, sent })) return [];

  return [
    sent[GUARDRAIL_CONVERSATION_VARIABLE] == null ? "input" : GUARDRAIL_CONVERSATION_VARIABLE,
  ];
}

/** What a judge reads as the conversation of a thread that starts with this request. */
export const NO_EARLIER_MESSAGES = "(no earlier messages in this conversation)";

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/** A conversation the prompt does not name, as the text it is among a judge's contexts. */
export const joinedConversationOf = (conversation: unknown): string =>
  `## ${GUARDRAIL_CONVERSATION_VARIABLE}\n${textOf(conversation)}`;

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
 * A judge's data. A decision always reads a conversation as a field of its own. For the others, one
 * the prompt does not name joins the contexts, since no placeholder carries it.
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
    const { [GUARDRAIL_CONVERSATION_VARIABLE]: transcript, ...placeholders } = values;
    const own = transcript === undefined ? read.data : { ...read.data, conversation: transcript };
    return { type: "default", data: own, placeholders };
  }
  const joined = Object.entries(values).filter(
    ([name]) => name === GUARDRAIL_CONVERSATION_VARIABLE && !named.has(name),
  );
  const contexts = [
    ...(toLangevalsContexts(read.data.contexts) ?? []),
    ...joined.map(([, value]) => joinedConversationOf(value)),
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

/** Why a guardrail does not judge a conversation it cannot read in full. */
export const GUARDRAIL_CONTENT_HIDDEN =
  "The conversation holds content this API key may not see, so the guardrail did not pass. Use a key that sees it, or send the conversation in the call.";

/** Why a guardrail did not pass when its evaluator answered nothing. */
export const GUARDRAIL_NO_VERDICT =
  "The evaluator answered no pass, fail, score or label, so the guardrail did not pass.";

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

/** A guardrail called over REST or an SDK; the gateway names the direction it checks. */
export function isApiGuardrailRun({
  isGuardrail,
  guardrailDirection,
}: Readonly<{
  isGuardrail?: boolean | undefined;
  guardrailDirection?: GuardrailCheckDirection | undefined;
}>): boolean {
  return isGuardrail === true && guardrailDirection === undefined;
}
