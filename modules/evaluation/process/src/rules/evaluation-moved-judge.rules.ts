/**
 * What a judge the upgrade wrote for a retired evaluator still needs: the fields that evaluator
 * required (ADR-286), while the judge's prompt reads them on this run.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { EvaluationDispatchData } from "@langwatch/evaluation-contract";
import {
  type EvaluatorDefinition,
  type EvaluatorTypes,
  LANGUAGE_DETECTION,
  promptVariablesOf,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { joinedConversationOf } from "./guardrail-call.rules.ts";
import {
  hasJudgedValue,
  hasPromptValue,
  settledJudgePromptOf,
} from "./judge-prompt-conditions.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

const NO_LANGUAGE_TO_COMPARE_WITH =
  "Skipped: there is no input to compare the output with, and no expected language is set.";
const NO_INPUT_TO_COMPARE_WITH = "Skipped: there is no input to compare the output with.";
const NO_CONVERSATION = "Skipped: the conversation is empty.";
const NO_EXPECTED_OUTPUT = "Skipped: there is no expected output to compare the output with.";

/** The fields a question names, which are all a retired evaluator's judge is sent. */
export function namedFieldsOf({
  prompt,
  data,
}: {
  prompt: string;
  data: Readonly<Record<string, unknown>>;
}): Record<string, unknown> {
  const named = new Set(promptVariablesOf(prompt));
  return Object.fromEntries(Object.entries(data).filter(([field]) => named.has(field)));
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

/**
 * The skipped result of a question the upgrade wrote that has nothing to compare or read, by the
 * old id and after the move alike; none for one its judge is asked.
 */
export function unaskedResultsOf({
  prompt,
  data,
}: {
  prompt: string;
  data: Readonly<Record<string, unknown>>;
}): SingleEvaluationResult[] {
  const skippedFor = (details: string) => [{ status: "skipped" as const, details }];
  if (prompt === RIGHT_LANGUAGE_PROMPT && isBlank(data.input)) {
    return skippedFor(NO_LANGUAGE_TO_COMPARE_WITH);
  }
  if (prompt === SAME_MEANING_PROMPT && isBlank(data.expected_output)) {
    return skippedFor(NO_EXPECTED_OUTPUT);
  }
  const readsConversation = promptVariablesOf(prompt).includes("conversation");
  const hasConversation = hasPromptValue({ name: "conversation", data });
  return readsConversation && !hasConversation ? skippedFor(NO_CONVERSATION) : [];
}

/**
 * What a retired evaluator's judge is not sent, as its question names all it reads: the agent's own
 * instructions, the statement's repeated variables and the files of the trace.
 */
export const NOTHING_BESIDE_ITS_QUESTION = {
  systemInstructions: "",
  variables: undefined,
  traceMedia: undefined,
} as const;

/** The data of a run as the retired evaluator's judge read it, before the upgrade moved it. */
export function dataAsBeforeMove<Data extends EvaluationDispatchData>({
  prompt,
  data,
}: {
  prompt: string;
  data: Data;
}): Data {
  if (data.type !== "default") return data;
  const { conversation } = data.placeholders ?? {};
  // A guardrail joins a conversation the prompt does not name to the contexts of a judge.
  const joined = joinedConversationOf(conversation);
  const contexts = (toLangevalsContexts(data.data.contexts) ?? []).filter((it) => it !== joined);
  const isJoined = contexts.length < (toLangevalsContexts(data.data.contexts) ?? []).length;
  const read = {
    ...data.data,
    ...(isJoined ? { contexts: JSON.stringify(contexts) } : {}),
    ...(conversation === undefined ? {} : { conversation }),
  };
  return { ...data, data: namedFieldsOf({ prompt, data: read }) };
}

type JudgeReads = Readonly<{
  prompt: string;
  data: Readonly<Record<string, unknown>>;
  traceMedia?: JudgeTraceMedia | undefined;
  isNullText?: boolean | undefined;
  /** Whether it is an online run, which reads a trace. */
  isOnTrace?: boolean | undefined;
}>;

/** The names a prompt reads that this run has no value for. */
export function unreadJudgeNamesOf({ prompt, ...run }: JudgeReads): {
  /** Those it reads whatever else is there. */
  blank: string[];
  hasNoContent: boolean;
  /** Every name it has no value for, one only a condition reads too. */
  unread: string[];
} {
  const lacksValue = (name: string) => !hasJudgedValue({ name, ...run });
  const named = promptVariablesOf(prompt);
  const blank = promptVariablesOf(settledJudgePromptOf({ prompt, ...run })).filter(lacksValue);
  const unread = named.filter(lacksValue);
  return { blank, hasNoContent: named.length > 0 && unread.length === named.length, unread };
}

/**
 * What the retired evaluator did with a run its judge has blank names for: a call without a
 * conversation reached it as an empty one, which it skipped.
 */
export function movedJudgeReadingOf({
  retiredType,
  requiredFields,
  ...reads
}: JudgeReads &
  Pick<EvaluatorDefinition<EvaluatorTypes>, "requiredFields"> &
  Readonly<{ retiredType: string }>):
  | { kind: "judged" }
  | { kind: "missing"; field: string }
  | { kind: "skipped"; result: SingleEvaluationResult } {
  const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
  const field = requiredFields.find((name) => blank.includes(name));
  // An online run records the cause of its skip beside the result.
  const reason = reads.isOnTrace ? { reason: "evaluator_missing_field" } : {};
  if (field === "conversation") return skipped(NO_CONVERSATION, reason);
  if (field) return { kind: "missing", field };
  if (retiredType === LANGUAGE_DETECTION && blank.includes("input")) {
    const isUnedited = reads.prompt === RIGHT_LANGUAGE_PROMPT;
    return skipped(isUnedited ? NO_LANGUAGE_TO_COMPARE_WITH : NO_INPUT_TO_COMPARE_WITH);
  }
  return hasNoContent ? skipped("No content to evaluate", reason) : { kind: "judged" };
}

function skipped(
  details: string,
  reason: { reason?: string } = {},
): { kind: "skipped"; result: SingleEvaluationResult } {
  return { kind: "skipped", result: { status: "skipped", details, ...reason } };
}
