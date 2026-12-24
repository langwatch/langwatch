/**
 * A guardrail call over REST or an SDK while its project fails closed (ADR-281): the body it may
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

/** The longest a guardrail call waits before it answers, whatever its evaluator is doing. */
export const GUARDRAIL_DEADLINE_MS = 30_000;

/** When the evaluator is stopped, so that its error is still recorded and answered in time. */
export const GUARDRAIL_JUDGE_DEADLINE_MS = 28_000;

/** How long a verdict waits for its record; after that it is answered and recorded behind it. */
export const GUARDRAIL_RECORD_WAIT_MS = 1_000;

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
  if (Object.hasOwn(body, "data")) return body;
  const call: Fields = {};
  const data: Fields = {};
  for (const [name, value] of Object.entries(body)) {
    (CALL_FIELDS.has(name) ? call : data)[name] = value;
  }

  return { ...call, data };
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
 * The first variable the evaluator reads that the call did not send: a declared or required
 * field, a name in the judge's prompt, or any content at all for a judge and PII detection.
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
  const has = (name: string): boolean => sent[name] !== undefined && sent[name] !== null;
  const isJudge = LLM_JUDGES.has(checkType);
  const prompt = isJudge && typeof settings?.prompt === "string" ? settings.prompt : "";
  const missing = [...new Set([...requiredFields, ...promptVariablesOf(prompt)])].filter(
    (name) => !has(name),
  );
  if (missing.length > 0) return missing;
  if (checkType === PII_DETECTION_EVALUATOR && !has("input") && !has("output")) return ["input"];
  if (!isJudge) return [];
  const content = Object.keys(sent).filter((name) => !SDK_DATA_FIELDS.has(name) && has(name));

  return content.length === 0 ? ["input"] : [];
}

/** The evaluator's data, with every other field sent kept for a judge whose prompt names it. */
export function guardrailDataOf({
  checkType,
  sent,
}: {
  checkType: string;
  sent: Fields;
}): EvaluationDispatchData {
  const { [GUARDRAIL_CONVERSATION_VARIABLE]: conversation, ...others } = sent;
  const isText = typeof conversation === "string" && !passesEvaluatorDataThrough(checkType);
  const data = getEvaluatorDataForParams(checkType, isText ? others : sent);
  if (data.type !== "default") return data;
  const placeholders = Object.fromEntries(
    Object.entries(isText ? sent : others).filter(
      ([name]) => name === GUARDRAIL_CONVERSATION_VARIABLE || !Object.hasOwn(data.data, name),
    ),
  );

  return Object.keys(placeholders).length === 0 ? data : { ...data, placeholders };
}

/** What a judge reads on a guardrail call: its own fields and the variables sent beside them. */
export function guardrailJudgeDataOf({
  data,
  placeholders,
}: {
  data: Fields;
  placeholders?: Fields | undefined;
}): Fields {
  return { ...data, ...placeholders };
}

/** A langevals judge reads input, output and contexts alone, so named variables join its input. */
export function langevalsGuardrailDataOf({
  evaluatorType,
  settings,
  data,
  placeholders,
}: {
  evaluatorType: string;
  settings: Fields | undefined;
  data: Fields;
  placeholders?: Fields | undefined;
}): Fields {
  if (!placeholders || !LLM_JUDGES.has(evaluatorType)) return data;
  const prompt = typeof settings?.prompt === "string" ? settings.prompt : "";
  const sections = promptVariablesOf(prompt).flatMap((name) => {
    const value = placeholders[name];
    if (value === undefined || value === null) return [];
    return [`## ${name}\n${typeof value === "string" ? value : JSON.stringify(value)}`];
  });
  if (sections.length === 0) return data;
  const input = typeof data.input === "string" && data.input ? [data.input] : [];

  return { ...data, input: [...input, ...sections].join("\n\n") };
}

export const GUARDRAIL_TIMED_OUT = `The evaluator did not answer within ${GUARDRAIL_JUDGE_DEADLINE_MS / 1000} seconds, so the guardrail did not pass.`;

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
