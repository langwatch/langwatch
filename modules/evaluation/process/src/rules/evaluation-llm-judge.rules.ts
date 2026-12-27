import { convertTo } from "@langwatch/dataset-contract";
import type { EvaluatorFailureCause } from "@langwatch/evaluation-contract";
/**
 * The TypeScript LLM judge (ADR-238): one judge for pass/fail, score and category results. Turns
 * the evaluator's settings and the mapped trace data into one forced tool call, and reads the
 * verdict back, with the answers the evaluator marks as failing deciding `passed`.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import {
  AVAILABLE_EVALUATORS,
  isJudgeEngine,
  judgeCategoryNamesOf,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
  type EvaluatorJudgeResultType,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { JudgeContentPart, JudgeMessage } from "@langwatch/model-provider-contract";
import { z } from "zod";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import {
  LLM_JUDGE_DEFAULT_MAX_TOKENS,
  type LlmJudgeContent,
  llmJudgeFittedContentOf,
  llmJudgeFittedStableOf,
  llmJudgeFittedVariablesOf,
  llmJudgeOmissionNoteOf,
  llmJudgeTokenBudgetOf,
  type LlmJudgeVariable,
  llmJudgeVariablesNoteOf,
} from "./evaluation-llm-judge-budget.rules.ts";
import {
  llmJudgeListResultOf,
  llmJudgeListSchemaOf,
  type LlmJudgeListSettings,
  llmJudgeListSettingsOf,
  type LlmJudgeListVerdict,
} from "./evaluation-llm-judge-list.rules.ts";
import {
  llmJudgeSentDataOf,
  llmJudgeSettingsSkipOf,
  type LlmJudgeSkipSettings,
  llmJudgeSkipSettingsOf,
  missingFieldsOf,
} from "./evaluation-llm-judge-skip.rules.ts";
import { settledJudgePromptOf } from "./judge-prompt-conditions.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** The legacy judge type of each result, whose catalogue defaults an unset setting reads. */
const JUDGE_TYPE_OF: Readonly<Record<EvaluatorJudgeResultType, keyof typeof AVAILABLE_EVALUATORS>> =
  {
    pass_fail: "langevals/llm_boolean",
    score: "langevals/llm_score",
    category: "langevals/llm_category",
  };

const REASONING = z
  .string()
  .describe(
    "A short justification, written before the answer: the condition the instructions give, the evidence in the content that settles it (quote the values or name the tool result), and the answer that follows.",
  );

// A score judge asks in langevals llm_score's words too, so one evaluator keeps its scores.
const SCORE_REASONING = z
  .string()
  .describe(
    "A short justification, written before the score: the parts of the task, the evidence in the content for each (quote the values or name the tool result), and how they combine into the final score",
  );
const SCORE_VALUE = "your final score for the task";

// A category judge asks in langevals llm_category's words: the same evidence on long agent
// transcripts got other labels with the pass/fail wording and the category list in the system turn.
const CATEGORY_REASONING = z
  .string()
  .describe(
    "A short justification, written before the label: the evidence in the content that decides the category (quote the values or name the tool result)",
  );
const CATEGORY_LABEL = "the final decision of the category for the message";
const TOOL_CALL_SUFFIX = ". Always output a valid json for the function call";

// The field is `result`, not `passed`: customer prompts often state a fail condition, and a
// judge asked "did it pass" flips their polarity (ported from langevals llm_boolean).
const RESULT_FRAMING =
  "Answer by calling the tool, setting `result` to exactly the true or false value the instructions above ask you to return. If they say when to return false, return false in that case and true in every other case. If they say when to return true, return true in that case and false in every other case. `result` is not a rating of the output, never invert it.";

export type LlmJudgeCategory = { name: string; description: string };

/** One message of a judge written as messages, as the Prompts page's messages editor writes it. */
export type LlmJudgeMessage = { role: "system" | "user" | "assistant"; content: string };

/** The turn that asks for the verdict after a last assistant message. */
const VERDICT_TURN = "Give your verdict on the above.";

/** The settings one judge call reads, with every unset one at its catalogue default. */
export type LlmJudgeSettings = {
  prompt: string;
  model: string | undefined;
  categories: LlmJudgeCategory[];
  min: number | undefined;
  max: number | undefined;
  /** The evaluator's max tokens for the whole call; unset reads as langevals' default. */
  maxTokens: number | undefined;
  /** The temperature the evaluator names; unset, the call asks for a deterministic verdict. */
  temperature: number | undefined;
  /** The reasoning effort the evaluator names, for a model that always reasons. */
  reasoningEffort: string | undefined;
  /** The judge's messages, in place of its prompt; the system ones make `prompt`. */
  messages?: LlmJudgeMessage[] | undefined;
} & LlmJudgeSkipSettings &
  LlmJudgeListSettings;

function defaultOf({
  resultType,
  key,
}: {
  resultType: EvaluatorJudgeResultType;
  key: string;
}): unknown {
  const settings = AVAILABLE_EVALUATORS[JUDGE_TYPE_OF[resultType]]?.settings as
    | Record<string, { default?: unknown }>
    | undefined;
  return settings?.[key]?.default;
}

/** The model the evaluator catalogue lists for a judge, as langevals runs an unset one. */
export function getLlmJudgeCatalogueModel(resultType: EvaluatorJudgeResultType): string {
  const model = defaultOf({ resultType, key: "model" });
  if (typeof model !== "string") throw new Error(`The ${resultType} judge lists no default model`);
  return model;
}

function categoriesOf(value: unknown): LlmJudgeCategory[] {
  if (!Array.isArray(value)) return [];
  const names = new Set(judgeCategoryNamesOf({ categories: value }));
  return value.flatMap((category: unknown) => {
    const { name, description } = (category ?? {}) as { name?: unknown; description?: unknown };
    if (typeof name !== "string" || !names.delete(name.trim())) return [];
    return [{ name: name.trim(), description: typeof description === "string" ? description : "" }];
  });
}

/** The saved messages with text; none, and the judge reads its prompt. */
function findMessagesWithText(value: unknown): LlmJudgeMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): LlmJudgeMessage[] => {
    const { role, content } = (item ?? {}) as { role?: unknown; content?: unknown };
    if (typeof content !== "string" || !content.trim()) return [];
    if (role !== "system" && role !== "user" && role !== "assistant") return [];
    return [{ role, content }];
  });
}

/** The settings that are numbers, each unset when the evaluator saved anything else. */
function numberSettingsOf(
  settings: Record<string, unknown> | undefined,
): Pick<LlmJudgeSettings, "min" | "max" | "maxTokens" | "temperature"> {
  return {
    min: typeof settings?.min === "number" ? settings.min : void 0,
    max: typeof settings?.max === "number" ? settings.max : void 0,
    maxTokens: typeof settings?.max_tokens === "number" ? settings.max_tokens : void 0,
    temperature: typeof settings?.temperature === "number" ? settings.temperature : void 0,
  };
}

/** The judge settings of a run: the evaluator's own, else the catalogue default of each. */
export function llmJudgeSettingsOf({
  resultType,
  settings,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: Record<string, unknown> | undefined;
}): LlmJudgeSettings {
  const prompt = settings?.prompt;
  const saved = categoriesOf(settings?.categories);
  const fallback = defaultOf({ resultType, key: "prompt" });
  const defaultPrompt = typeof fallback === "string" ? fallback : "";
  const withText = findMessagesWithText(settings?.messages);
  const messages = withText.length > 0 ? withText : undefined;
  const systemText = messages
    ?.flatMap((message) => (message.role === "system" ? [message.content] : []))
    .join("\n\n");
  return {
    prompt: systemText ?? (typeof prompt === "string" && prompt.trim() ? prompt : defaultPrompt),
    ...(messages ? { messages } : {}),
    model: typeof settings?.model === "string" && settings.model ? settings.model : void 0,
    // Saved categories, an empty list included, win; only an unset list reads the default.
    categories:
      resultType !== "category" || Array.isArray(settings?.categories)
        ? saved
        : categoriesOf(defaultOf({ resultType, key: "categories" })),
    ...numberSettingsOf(settings),
    ...llmJudgeSkipSettingsOf(settings),
    ...(resultType === "score" ? llmJudgeListSettingsOf(settings) : {}),
    reasoningEffort:
      typeof settings?.reasoning_effort === "string" ? settings.reasoning_effort : void 0,
  };
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;
const CONTENT_KEYS = ["input", "output", "contexts"] as const;
type ContentKey = (typeof CONTENT_KEYS)[number];

/** The content fields the prompt names: their text goes into the task instead of a section. */
function namedContentOf(prompt: string): Set<ContentKey> {
  const names = new Set([...prompt.matchAll(PLACEHOLDER)].map((match) => match[1]));
  return new Set(CONTENT_KEYS.filter((key) => names.has(key)));
}

/** The fields a judge reads, first the ones it is sent first: its files are labelled in order. */
export function llmJudgeFieldNamesOf({
  prompt,
  stableVariables = [],
}: {
  prompt: string;
  stableVariables?: readonly string[] | undefined;
}): string[] {
  const named = [...prompt.matchAll(PLACEHOLDER)].map(([, name]) => name ?? "");
  return [...new Set([...stableVariables, ...CONTENT_KEYS, ...named])];
}

/** How many times the template names a content field, each of which sends its text. */
function usesIn({ template, key }: { template: string; key: ContentKey }): number {
  return [...template.matchAll(PLACEHOLDER)].filter((match) => match[1] === key).length;
}

/** A variable the prompt names, other than input, output and contexts, that carries text. */
function hasNamedVariableText({ prompt, data }: { prompt: string; data: Record<string, unknown> }) {
  return [...prompt.matchAll(PLACEHOLDER)].some(([, name]) => {
    if (!name || (CONTENT_KEYS as readonly string[]).includes(name)) return false;
    return Object.hasOwn(data, name) && textOf(data[name]) !== "";
  });
}

/** The variables the prompt names beside the content that this run carries, with their uses. */
function namedVariablesOf({
  prompt,
  values,
}: {
  prompt: string;
  values: Record<string, string>;
}): LlmJudgeVariable[] {
  const uses = new Map<string, number>();
  for (const [, name] of prompt.matchAll(PLACEHOLDER)) {
    if (!name || (CONTENT_KEYS as readonly string[]).includes(name)) continue;
    if (values[name] && Object.hasOwn(values, name)) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  return [...uses].map(([name, count]) => ({ name, text: values[name] ?? "", uses: count }));
}

/** `{{name}}` in the prompt filled with the value of that name; unknown names stay. */
function filledPrompt({
  prompt,
  values,
}: {
  prompt: string;
  values: Record<string, string>;
}): string {
  return prompt.replace(PLACEHOLDER, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] ?? "") : whole,
  );
}

/** Said first, so the filled copy in the user turn is not read as something to judge itself. */
const FILLED_BELOW =
  "You are the judge. The user's message repeats the instructions below with the content filled in: judge that content.";

/**
 * The prompt as the system turn repeats it: a name reads as a pointer to the user turn, the same on
 * every run. Some models judged the bare `{{output}}` in place of the content.
 */
function pointedPrompt(prompt: string): string {
  const pointed = prompt.replace(
    PLACEHOLDER,
    (_whole, name: string) => `the ${name.replace(/[_.]+/g, " ").trim()} below`,
  );
  return pointed === prompt ? prompt : `${FILLED_BELOW}\n\n${pointed}`;
}

function contextsTextOf(contexts: readonly string[]): string {
  return contexts.map((context, index) => `${index + 1}. ${context}`).join("\n");
}

/** The content fields this run maps, as fitted. */
function contentValuesOf({
  data,
  content,
}: {
  data: Record<string, unknown>;
  content: LlmJudgeContent;
}): Record<string, string> {
  return {
    ...(Object.hasOwn(data, "input") ? { input: content.input } : {}),
    ...(Object.hasOwn(data, "output") ? { output: content.output } : {}),
    ...(Object.hasOwn(data, "contexts") ? { contexts: contextsTextOf(content.contexts) } : {}),
  };
}

/** The fields an evaluator reads, which a prompt may name on a run that has no value for them. */
const NO_FIELD_VALUES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(CONTENT_KEYS.map((key) => [key, ""])),
  conversation: "",
  expected_output: "",
  expected_contexts: "",
};

/**
 * The text of every mapped name, the content ones as fitted, so each is counted once. A field the
 * run has no value for is empty; a name that is no field and not mapped stays as it was typed.
 */
function placeholderValuesOf({
  data,
  content,
}: {
  data: Record<string, unknown>;
  content: LlmJudgeContent;
}): Record<string, string> {
  const values: Record<string, string> = { ...NO_FIELD_VALUES };
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined || value === null) values[name] = "";
    else values[name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return { ...values, ...contentValuesOf({ data, content }) };
}

function categoryList(categories: readonly LlmJudgeCategory[]): string {
  const lines = categories.map(({ name, description }) =>
    description ? `- ${name}: ${description}` : `- ${name}`,
  );
  return `# Categories\n${lines.join("\n")}`;
}

function scoreRangeLine({ min, max }: Pick<LlmJudgeSettings, "min" | "max">): string {
  if (min === undefined && max === undefined) return "";
  return `\n\nThe score runs from ${min ?? 0} to ${max ?? 1}.`;
}

/** The task with what each result type asks: the evaluator's own prompt, or it filled. */
function taskOf({
  resultType,
  settings,
  values,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  values?: Record<string, string> | undefined;
}): string {
  const prompt = values ? filledPrompt({ prompt: settings.prompt, values }) : settings.prompt;
  if (resultType === "category") return `${prompt}\n\n${categoryList(settings.categories)}`;
  if (resultType === "score") return `${prompt}${scoreRangeLine(settings)}`;
  return prompt;
}

/** A mapped value as langevals reads it: its text, empty when there is none. */
function textOf(value: unknown): string {
  const text = convertTo(value, "string");
  return typeof text === "string" && text.trim().length > 0 ? text : "";
}

/** The mapped input, output and contexts, each read the way the langevals request reads it. */
function contentOf(data: Record<string, unknown>): LlmJudgeContent {
  const contexts = (toLangevalsContexts(data.contexts) ?? []).filter((text) => text.trim());
  return { input: textOf(data.input), output: textOf(data.output), contexts };
}

/** Whether a call has an input, an output, a context or the conversation its prompt names. */
export function hasJudgeContent({
  prompt,
  data,
}: {
  prompt: string;
  data: Record<string, unknown>;
}): boolean {
  if (!isBlankContent(contentOf(data))) return true;
  const { conversation } = data;
  return hasNamedVariableText({ prompt, data: { conversation } });
}

/** The sections of the content the prompt does not name, in langevals' order. */
function sectionsOf({
  content: { input, output, contexts },
  named,
}: {
  content: LlmJudgeContent;
  named: Set<ContentKey>;
}): string {
  const sections = [
    ...(input && !named.has("input") ? [`# Input\n${input}`] : []),
    ...(output && !named.has("output") ? [`# Output\n${output}`] : []),
    ...(contexts.length > 0 && !named.has("contexts")
      ? [`# Contexts\n${contextsTextOf(contexts)}`]
      : []),
  ];
  return sections.join("\n\n");
}

/** A score some models (gpt-6-luna on Bedrock) send as text, read as its number; else as sent. */
function numberFromNumericText(value: unknown): unknown {
  return typeof value === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value) ? Number(value) : value;
}

/** A label folded for comparison: no surrounding quotes or spaces, one space between words. */
function foldedLabel(label: string): string {
  return label
    .trim()
    .replace(/^["'`]+|["'`.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** A label that names one category in other case, spacing or quotes, as that category's name. */
function categoryNamed({ value, names }: { value: unknown; names: readonly string[] }): unknown {
  if (typeof value !== "string" || names.includes(value)) return value;
  const matches = names.filter((name) => foldedLabel(name) === foldedLabel(value));
  return matches.length === 1 ? matches[0] : value;
}

/** The verdict tool's arguments for a result type. */
export function llmJudgeVerdictSchemaOf({
  resultType,
  categories,
}: {
  resultType: EvaluatorJudgeResultType;
  categories: readonly LlmJudgeCategory[];
}): z.ZodType<LlmJudgeVerdict> {
  if (resultType === "pass_fail") {
    return z.object({
      reasoning: REASONING,
      result: z.boolean().describe("Exactly the true or false value the instructions ask for."),
    });
  }
  if (resultType === "score") {
    return z.object({
      reasoning: SCORE_REASONING,
      score: z.preprocess(numberFromNumericText, z.number()).describe(SCORE_VALUE),
    });
  }
  const names = categories.map((category) => category.name);
  const [first, ...rest] = names;
  return z.object({
    reasoning: CATEGORY_REASONING,
    label: z
      .preprocess((value) => categoryNamed({ value, names }), z.enum([first ?? "", ...rest]))
      .describe(CATEGORY_LABEL),
  });
}

/** What the verdict tool answers with one verdict, by result type. */
export type LlmJudgeSingleVerdict =
  | { reasoning: string; result: boolean }
  | { reasoning: string; score: number }
  | { reasoning: string; label: string };

export type LlmJudgeVerdict = LlmJudgeSingleVerdict | LlmJudgeListVerdict;

type LlmJudgeSkip = { kind: "skip"; details: string; reason?: EvaluatorFailureCause };

/** One judge call, or why there is nothing to ask. */
export type LlmJudgeRequest =
  | {
      kind: "ask";
      system: string;
      messages: JudgeMessage[];
      schema: z.ZodType<LlmJudgeVerdict>;
      /** What the judge did not see when the content was cut to the max tokens. */
      note?: string | undefined;
      /** The stable block as sent, which a cache marker covers; empty when there is none. */
      stableText: string;
    }
  | LlmJudgeSkip;

/** The system turn: the prompt pointing at the content, and what the result type asks. */
function systemOf({
  resultType,
  settings,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
}): string {
  const prompt = pointedPrompt(settings.prompt);
  if (resultType === "pass_fail") return `${prompt}\n\n${RESULT_FRAMING}`;
  if (resultType === "category") return `${prompt}${TOOL_CALL_SUFFIX}`;
  return `${prompt}${TOOL_CALL_SUFFIX}${scoreRangeLine(settings)}`;
}

/** Every text the judge's template holds: its messages, or its prompt. */
export function llmJudgeTemplateOf(settings: LlmJudgeSettings): string {
  return settings.messages?.map((message) => message.content).join("\n\n") ?? settings.prompt;
}

/**
 * What one run asks once its prompt's conditions are settled: the judge's text with the sides this
 * run takes, and the data without a content field that only a side left out names.
 */
export function settledJudgeRunOf({
  settings,
  data,
  traceMedia,
}: {
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
  traceMedia?: JudgeTraceMedia | undefined;
}): { settings: LlmJudgeSettings; data: Record<string, unknown> } {
  const settle = (prompt: string) => settledJudgePromptOf({ prompt, data, traceMedia });
  const messages = settings.messages
    ?.map((message) => ({ ...message, content: settle(message.content) }))
    .filter((message) => message.content.trim() !== "");
  const { skipWhenMissing } = settings;
  const settled: LlmJudgeSettings = {
    ...settings,
    prompt: settle(settings.prompt),
    // Read on the whole run: a field only the unused side names is there, though it is not sent.
    ...(skipWhenMissing
      ? { skipWhenMissing: missingFieldsOf({ groups: skipWhenMissing, data }) }
      : {}),
    ...(messages ? { messages } : {}),
  };
  const kept = namedContentOf(llmJudgeTemplateOf(settled));
  const leftOut: readonly string[] = [...namedContentOf(llmJudgeTemplateOf(settings))].filter(
    (name) => !kept.has(name),
  );
  if (leftOut.length === 0) return { settings: settled, data };
  const sent = Object.entries(data).filter(([name]) => !leftOut.includes(name));
  return { settings: settled, data: Object.fromEntries(sent) };
}

/** The text of the turns after the system one. */
function turnsTemplateOf(messages: readonly LlmJudgeMessage[]): string {
  const turns = messages.filter((message) => message.role !== "system");
  return turns.map((message) => message.content).join("\n\n");
}

/** A messages judge's system turn: its system messages with what the result type asks. */
function messagesSystemOf({
  resultType,
  settings,
  values,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  values?: Record<string, string> | undefined;
}): string {
  const instructions = taskOf({ resultType, settings, values }).trim();
  if (resultType === "pass_fail") return `${instructions}\n\n${RESULT_FRAMING}`.trim();
  if (resultType === "category") return `${instructions}${TOOL_CALL_SUFFIX}`;
  return instructions;
}

/**
 * A messages judge's turns, filled, in order. The content the messages do not name opens the
 * last user turn, after the files; after a last assistant message a user turn asks for the verdict.
 */
function messageTurnsOf({
  messages,
  values,
  sections,
  stablePart,
  mediaParts,
}: {
  messages: readonly LlmJudgeMessage[];
  values: Record<string, string>;
  sections: string;
  stablePart: JudgeContentPart[];
  mediaParts: readonly JudgeContentPart[];
}): JudgeMessage[] {
  const turns = messages.flatMap((message) =>
    message.role === "system"
      ? []
      : [{ role: message.role, text: filledPrompt({ prompt: message.content, values }) }],
  );
  const last = turns.at(-1);
  if (last?.role === "user") last.text = sections ? `${sections}\n\n${last.text}` : last.text;
  else turns.push({ role: "user", text: sections || VERDICT_TURN });
  const firstUser = turns.findIndex((turn) => turn.role === "user");
  return turns.map((turn, index): JudgeMessage => {
    if (turn.role === "assistant") return { role: "assistant", content: turn.text };
    const stable = index === firstUser ? stablePart : [];
    const files = index === turns.length - 1 ? mediaParts : [];
    return { role: "user", content: [...stable, ...files, { type: "text", text: turn.text }] };
  });
}

const STABLE_CONTEXT_HEADING =
  "# Stable context\nThe same on every run; the task below refers to it by name.";

/** The stable variables this run carries, in the order the judge lists them. */
function stableOf({
  data,
  stableVariables,
}: {
  data: Record<string, unknown>;
  stableVariables: readonly string[];
}): { name: string; text: string }[] {
  return [...new Set(stableVariables)].flatMap((name) => {
    if (!Object.hasOwn(data, name)) return [];
    const value = data[name];
    const text =
      name === "contexts"
        ? contextsTextOf((toLangevalsContexts(value) ?? []).filter((item) => item.trim()))
        : textOf(value);
    return text ? [{ name, text }] : [];
  });
}

/** The stable block: one section per stable variable, nothing that changes between traces. */
function stableContextTextOf(stable: readonly { name: string; text: string }[]): string {
  const sections = stable.map(({ name, text }) => `## ${name}\n${text}`);
  return [STABLE_CONTEXT_HEADING, ...sections].join("\n\n");
}

/** The prompt's names but the content's, filled with what fits, or why no variable fits. */
function fittedValuesOf({
  resultType,
  settings,
  data,
  content,
  budget,
  system,
  stableText,
  pointers,
  judgeable,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
  content: LlmJudgeContent;
  budget: number;
  /** A prompt judge's system turn, which never holds the trace's own text. */
  system: string;
  stableText: string;
  pointers: Record<string, string>;
  /** Whether the run has text to judge when none of its variables fits. */
  judgeable: boolean;
}): { kind: "fitted"; values: Record<string, string>; note: string } | LlmJudgeSkip {
  const blank: LlmJudgeContent = { input: "", output: "", contexts: [] };
  const mapped = placeholderValuesOf({ data, content: blank });
  const template = llmJudgeTemplateOf(settings);
  const variables = namedVariablesOf({ prompt: template, values: mapped });
  const names = new Set(variables.map(({ name }) => name));
  const others = {
    ...Object.fromEntries(Object.entries(mapped).filter(([name]) => !names.has(name))),
    ...pointers,
  };
  const fitted = llmJudgeFittedVariablesOf({
    variables,
    content,
    budget,
    reservedTexts: [
      stableText,
      ...unfilledTextsOf({ resultType, settings, system, values: others }),
    ],
    usesOf: (key) => usesIn({ template, key }),
  });
  if (!judgeable && fitted.sent.length === 0) {
    const details = `The maximum of ${budget} tokens leaves no room for the content`;
    return { kind: "skip", details, reason: "evaluator_input_too_large" };
  }
  const sent = Object.fromEntries(fitted.sent.map(({ name, text }) => [name, text]));
  return {
    kind: "fitted",
    values: { ...others, ...sent },
    note: llmJudgeVariablesNoteOf({ ...fitted, budget }),
  };
}

/** The system turn and the turns after it before the content fills them, for the budget. */
function unfilledTextsOf({
  resultType,
  settings,
  system,
  values,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  system: string;
  values: Record<string, string>;
}): string[] {
  const { messages } = settings;
  if (!messages) return [system, taskOf({ resultType, settings, values })];
  return [
    messagesSystemOf({ resultType, settings, values }),
    filledPrompt({ prompt: turnsTemplateOf(messages), values }),
  ];
}

/** The system turn and the turns after it, with the stable text a cached prefix ends on. */
function askedTurnsOf({
  resultType,
  settings,
  system,
  values,
  blankValues,
  sections,
  stableText,
  mediaParts,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  /** A prompt judge's system turn, which never holds the trace's own text. */
  system: string;
  values: Record<string, string>;
  blankValues: Record<string, string>;
  sections: string;
  stableText: string;
  mediaParts: readonly JudgeContentPart[];
}): { system: string; messages: JudgeMessage[]; stableText: string } {
  const { messages } = settings;
  const filled = messages ? messagesSystemOf({ resultType, settings, values }) : system;
  // The provider reads the system turn first: one that holds this trace's own text would make
  // every cached prefix new, so its stable block is sent without the marker.
  const isPrefixStable =
    !messages || filled === messagesSystemOf({ resultType, settings, values: blankValues });
  const stablePart: JudgeContentPart[] = stableText
    ? [{ type: "text", text: stableText, ...(isPrefixStable ? { cacheBreakpoint: true } : {}) }]
    : [];
  return {
    system: filled,
    messages: messages
      ? messageTurnsOf({ messages, values, sections, stablePart, mediaParts })
      : promptTurnsOf({ resultType, settings, values, sections, stablePart, mediaParts }),
    stableText: isPrefixStable ? stableText : "",
  };
}

function requestSchemaOf({
  resultType,
  settings: { scoreFromList, skipDontKnow, categories },
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
}): z.ZodType<LlmJudgeVerdict> {
  if (scoreFromList) return llmJudgeListSchemaOf({ scoreFromList, skipDontKnow });
  return llmJudgeVerdictSchemaOf({ resultType, categories });
}

/** What the call may hold: a judge that skips long content sends all of the rest, uncut. */
function requestBudgetOf({
  settings: { maxTokens, skipOverMaxTokens, model },
  mediaTokens,
}: {
  settings: LlmJudgeSettings;
  mediaTokens: number | undefined;
}): number {
  return llmJudgeTokenBudgetOf({
    maxTokens: skipOverMaxTokens ? (maxTokens ?? 0) + LLM_JUDGE_DEFAULT_MAX_TOKENS : maxTokens,
    model,
    mediaTokens,
  });
}

/** The system turn before the content fills it. */
function unfilledSystemOf({
  resultType,
  settings,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
}): string {
  return settings.messages
    ? messagesSystemOf({ resultType, settings })
    : systemOf({ resultType, settings });
}

/**
 * The judge call for one run: the evaluator's own prompt as the system turn; the stable context
 * (ADR-249), then the content and the prompt filled with it, as the user turn. Content the prompt
 * names is counted in each place it is named; a stable variable is sent once, in the stable block.
 */
export function llmJudgeRequestOf({
  resultType,
  settings,
  data: given,
  stableVariables = [],
  contextOnly = [],
  media,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
  /** Variables whose value repeats across runs (ADR-249), sent ahead as the cached prefix. */
  stableVariables?: readonly string[] | undefined;
  /** Stable variables that are context only: with nothing else, the run has nothing to judge. */
  contextOnly?: readonly string[] | undefined;
  /** The images and audio the text names by label, and the tokens they take. */
  media?: Readonly<{ parts: readonly JudgeContentPart[]; tokens: number }> | undefined;
}): LlmJudgeRequest {
  if (resultType === "category" && settings.categories.length === 0) {
    return { kind: "skip", details: "The category judge lists no categories to answer with" };
  }
  const instructions = taskOf({ resultType, settings });
  const template = llmJudgeTemplateOf(settings);
  const data = llmJudgeSentDataOf({ settings, prompt: template, data: given });
  const refused = llmJudgeSettingsSkipOf({ settings, prompt: template, data: given });
  if (refused.kind === "skip") return refused;
  const system = unfilledSystemOf({ resultType, settings });
  const budget = requestBudgetOf({ settings, mediaTokens: media?.tokens });
  const stableSections = stableOf({ data, stableVariables });
  const sectionNames = new Set(stableSections.map(({ name }) => name));
  const traceContent = contentOf(
    Object.fromEntries(Object.entries(data).filter(([name]) => !sectionNames.has(name))),
  );
  const stable = llmJudgeFittedStableOf({
    sections: stableSections,
    budget,
    // A messages judge's system turn already holds its instructions; its other turns do not.
    reservedTexts: [system, settings.messages ? turnsTemplateOf(settings.messages) : instructions],
    perTraceContent: !isBlankContent(traceContent),
  });
  const stableNames = new Set(stable.map(({ name }) => name));
  const perTrace = Object.fromEntries(
    Object.entries(data).filter(([name]) => !stableNames.has(name)),
  );
  const content = contentOf(perTrace);
  const hasContent = !isBlankContent(content);
  const stableJudgeable = stable.some(({ name }) => !contextOnly.includes(name));
  const judgeable = stableJudgeable || hasNamedVariableText({ prompt: template, data: perTrace });
  if (!hasContent && !judgeable) {
    return nothingToJudgeOf({
      isStableDropped: stableSections.some(({ name }) => !contextOnly.includes(name)),
      budget,
    });
  }
  const named = namedContentOf(template);
  const stableText = stable.length > 0 ? stableContextTextOf(stable) : "";
  const pointers = Object.fromEntries(
    stable.map(({ name }) => [name, `"${name}" in the stable context above`]),
  );
  const filled = fittedValuesOf({
    resultType,
    settings,
    system,
    data: perTrace,
    content,
    budget,
    stableText,
    pointers,
    judgeable: hasContent || stableJudgeable,
  });
  if (filled.kind === "skip") return filled;
  const fitted = llmJudgeFittedContentOf({
    content,
    budget,
    reservedTexts: [
      stableText,
      ...unfilledTextsOf({ resultType, settings, system, values: filled.values }),
    ],
    usesOf: (key) => usesIn({ template, key }),
  });
  if (fitted.kind === "skip") return fitted;
  if (settings.scoreFromList === "average_precision" && fitted.omittedTokens > 0) {
    // The score needs every context at its own rank, so none may be left out.
    const details = `The contexts are larger than the maximum of ${budget} tokens`;
    return { kind: "skip", details, reason: "evaluator_input_too_large" };
  }
  const values = {
    ...filled.values,
    ...contentValuesOf({ data: perTrace, content: fitted.content }),
  };
  const sections = sectionsOf({ content: fitted.content, named });
  const asked = askedTurnsOf({
    resultType,
    settings,
    system,
    values,
    blankValues: filled.values,
    sections,
    stableText,
    mediaParts: media?.parts ?? [],
  });
  const notes = [
    ...(fitted.omittedTokens > 0 ? [llmJudgeOmissionNoteOf(fitted)] : []),
    filled.note,
  ].filter(Boolean);

  return {
    kind: "ask",
    ...asked,
    schema: requestSchemaOf({ resultType, settings }),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}

function isBlankContent({ input, output, contexts }: LlmJudgeContent): boolean {
  return !input && !output && contexts.length === 0;
}

/** Why the judge is not asked: the stable content was over the budget, or there was no content. */
function nothingToJudgeOf({
  isStableDropped,
  budget,
}: {
  isStableDropped: boolean;
  budget: number;
}): LlmJudgeRequest {
  if (isStableDropped) {
    return {
      kind: "skip",
      details: `The maximum of ${budget} tokens leaves no room for the stable content`,
      reason: "evaluator_input_too_large",
    };
  }
  return {
    kind: "skip",
    details: "No content to evaluate",
    reason: "evaluator_missing_field",
  };
}

/** A prompt judge's one user turn: the content it does not name, then the task filled. */
function promptTurnsOf({
  resultType,
  settings,
  values,
  sections,
  stablePart,
  mediaParts,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  values: Record<string, string>;
  sections: string;
  stablePart: JudgeContentPart[];
  mediaParts: readonly JudgeContentPart[];
}): JudgeMessage[] {
  const task = taskOf({ resultType, settings, values });
  const text = sections ? `${sections}\n\n# Task\n${task}` : `# Task\n${task}`;
  return [{ role: "user", content: [...stablePart, ...mediaParts, { type: "text", text }] }];
}

/** The verdict fields of a result, which the failing answers decide. */
type JudgedFields = {
  status: string;
  passed?: boolean | null | undefined;
  score?: number | null | undefined;
  label?: string | null | undefined;
};

/**
 * A judge's result with its failing answers applied: a marked answer fails the run, any other
 * passes. A pass/fail answer is kept as the label, so applying it twice changes nothing. A judge
 * with none marked keeps its result: pass/fail fails on `false`, category records no verdict.
 */
export function failOnApplied<Result extends JudgedFields>({
  engine,
  result,
}: {
  engine: EvaluatorEngine | null | undefined;
  result: Result;
}): Result {
  if (!engine || !isJudgeEngine(engine) || result.status !== "processed") return result;
  const failOn = engine.failOn ?? [];
  if (failOn.length === 0) return result;
  if (engine.resultType === "category") {
    const { label } = result;
    return typeof label === "string" ? { ...result, passed: !failOn.includes(label) } : result;
  }
  if (engine.resultType !== "pass_fail") return result;
  const answer = result.label ?? (typeof result.passed === "boolean" ? String(result.passed) : "");
  if (answer !== "true" && answer !== "false") return result;
  const passed = !failOn.includes(answer);
  return { ...result, label: answer, passed, score: passed ? 1 : 0 };
}

/**
 * The result one verdict records, with the judge's failing answers applied. A score judge
 * records its score, as langevals did; a note on cut content follows the justification.
 */
export function llmJudgeResultOf({
  engine,
  verdict,
  costUsd,
  note,
  list = {},
}: {
  engine: EvaluatorJudgeEngine;
  verdict: LlmJudgeVerdict;
  costUsd: number | null;
  note?: string | undefined;
  /** How a list judge's verdict is scored, with the run's own fields. */
  list?: Pick<LlmJudgeListSettings, "scoreFromList"> & { data?: Record<string, unknown> };
}): SingleEvaluationResult {
  const cost = costUsd === null ? {} : { cost: { amount: costUsd, currency: "USD" } };
  if ("items" in verdict || "contexts" in verdict) {
    const { scoreFromList = "share", data = {} } = list;
    const result = llmJudgeListResultOf({ scoreFromList, verdict, data });
    // The call was paid for whatever its list came to, so a skip or an error keeps its cost too.
    return { ...result, ...cost, details: [result.details, note].filter(Boolean).join("\n\n") };
  }
  const details = note ? `${verdict.reasoning}\n\n${note}` : verdict.reasoning;
  const base = { status: "processed" as const, details, ...cost };
  if ("result" in verdict) {
    const raw = { ...base, passed: verdict.result, score: verdict.result ? 1 : 0 };
    return failOnApplied({ engine, result: raw });
  }
  if ("score" in verdict) return { ...base, score: verdict.score };
  return failOnApplied({ engine, result: { ...base, label: verdict.label } });
}
