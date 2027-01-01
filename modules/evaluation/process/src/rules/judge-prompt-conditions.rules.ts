/**
 * Settles the conditions in a judge's prompt, `{% if name %}...{% endif %}`, on what one run
 * carries, before anything measures, fills or sends it.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { settledPromptOf } from "@langwatch/evaluator-contract";

import { type JudgeTraceMedia, traceFilesOf } from "./evaluation-judge-media-scan.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

type Fields = Readonly<Record<string, unknown>>;

/** The variable that holds the turns of a conversation, which may arrive as their JSON. */
const CONVERSATION = "conversation";

/** The fields that hold a list of texts, which may arrive as its JSON. */
export const LIST_FIELDS: ReadonlySet<string> = new Set(["contexts", "expected_contexts"]);

/**
 * Whether a field holds anything to read: 0 and false do, blank text and an empty list do not.
 * A trace mapping writes a source that is null as the text `null`.
 */
function hasText(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return !["", "null"].includes(value.trim());
  if (Array.isArray(value)) return value.some(hasText);
  return typeof value !== "object" || Object.keys(value).length > 0;
}

/** Whether a conversation holds a turn with text: a call that has none carries the text `[]`. */
function hasTurn(value: unknown): boolean {
  if (typeof value !== "string") {
    if (typeof value !== "object" || value === null) return hasText(value);
    return Object.values(value).some(hasTurn);
  }
  if (!value.trim().startsWith("[")) return hasText(value);
  try {
    return hasTurn(JSON.parse(value));
  } catch {
    // A transcript may open with a bracket of its own.
    return true;
  }
}

/** Whether the run gives the prompt a value of that name. */
export function hasPromptValue({
  name,
  data,
  isNullText = false,
}: {
  name: string;
  data: Fields;
  /** The run's null sources are empty already, so the text `null` is what was said. */
  isNullText?: boolean | undefined;
}): boolean {
  if (!Object.hasOwn(data, name)) return false;
  const value = data[name];
  if (name === CONVERSATION) return hasTurn(value);
  if (LIST_FIELDS.has(name)) return hasText(toLangevalsContexts(value));
  return hasText(value) || (isNullText && typeof value === "string" && value.trim() === "null");
}

/** Whether a judge has anything to read under that name: its text, or a file it is sent. */
export function hasJudgedValue({
  name,
  data,
  traceMedia,
  isNullText,
}: {
  name: string;
  data: Fields;
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
  isNullText?: boolean | undefined;
}): boolean {
  if (hasPromptValue({ name, data, isNullText })) return true;
  if (traceMedia === undefined || !Object.hasOwn(data, name)) return false;
  return traceFilesOf({ field: name, value: data[name], traceMedia }).length > 0;
}

/** The prompt as this run reads it; a field the judge is sent a file of counts as a value. */
export function settledJudgePromptOf({
  prompt,
  data,
  traceMedia,
  isNullText,
}: {
  prompt: string;
  data: Fields;
  traceMedia?: JudgeTraceMedia | undefined;
  isNullText?: boolean | undefined;
}): string {
  return settledPromptOf({
    prompt,
    hasValue: (name) => hasJudgedValue({ name, data, traceMedia, isNullText }),
  });
}
