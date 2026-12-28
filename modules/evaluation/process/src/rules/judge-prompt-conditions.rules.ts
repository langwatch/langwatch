/**
 * Settles the conditions in a judge's prompt, `{% if name %}...{% endif %}`, on what one run
 * carries, before anything measures, fills or sends it.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { settledPromptOf } from "@langwatch/evaluator-contract";

import { type JudgeTraceMedia, traceFilesOf } from "./evaluation-judge-media-scan.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

type Fields = Readonly<Record<string, unknown>>;

/** The fields that hold a list of texts, which may arrive as its JSON. */
export const LIST_FIELDS: ReadonlySet<string> = new Set(["contexts", "expected_contexts"]);

/** Whether a field holds anything to read: 0 and false do, blank text and an empty list do not. */
function hasText(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some(hasText);
  return typeof value !== "object" || Object.keys(value).length > 0;
}

/** Whether the run gives the prompt a value of that name. */
export function hasPromptValue({ name, data }: { name: string; data: Fields }): boolean {
  if (!Object.hasOwn(data, name)) return false;
  const value = data[name];
  return LIST_FIELDS.has(name) ? hasText(toLangevalsContexts(value)) : hasText(value);
}

/** The prompt as this run reads it; a field the judge is sent a file of counts as a value. */
export function settledJudgePromptOf({
  prompt,
  data,
  traceMedia,
}: {
  prompt: string;
  data: Fields;
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
}): string {
  const hasFile = (name: string) =>
    traceMedia !== undefined &&
    Object.hasOwn(data, name) &&
    traceFilesOf({ field: name, value: data[name], traceMedia }).length > 0;
  return settledPromptOf({
    prompt,
    hasValue: (name) => hasPromptValue({ name, data }) || hasFile(name),
  });
}
