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

import {
  type LlmJudgeContent,
  llmJudgeFittedContentOf,
  llmJudgeFittedStableOf,
  llmJudgeFittedVariablesOf,
  llmJudgeOmissionNoteOf,
  llmJudgeTokenBudgetOf,
  type LlmJudgeVariable,
  llmJudgeVariablesNoteOf,
} from "./evaluation-llm-judge-budget.rules.ts";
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
};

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

function categoriesOf(value: unknown): LlmJudgeCategory[] {
  if (!Array.isArray(value)) return [];
  const names = new Set(judgeCategoryNamesOf({ categories: value }));
  return value.flatMap((category: unknown) => {
    const { name, description } = (category ?? {}) as { name?: unknown; description?: unknown };
    if (typeof name !== "string" || !names.delete(name.trim())) return [];
    return [{ name: name.trim(), description: typeof description === "string" ? description : "" }];
  });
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
  return {
    prompt: typeof prompt === "string" && prompt.trim() ? prompt : defaultPrompt,
    model: typeof settings?.model === "string" && settings.model ? settings.model : void 0,
    // Saved categories, an empty list included, win; only an unset list reads the default.
    categories:
      resultType !== "category" || Array.isArray(settings?.categories)
        ? saved
        : categoriesOf(defaultOf({ resultType, key: "categories" })),
    min: typeof settings?.min === "number" ? settings.min : void 0,
    max: typeof settings?.max === "number" ? settings.max : void 0,
    maxTokens: typeof settings?.max_tokens === "number" ? settings.max_tokens : void 0,
    temperature: typeof settings?.temperature === "number" ? settings.temperature : void 0,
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

/** The text of every mapped name, the content ones as fitted, so each is counted once. */
function placeholderValuesOf({
  data,
  content,
}: {
  data: Record<string, unknown>;
  content: LlmJudgeContent;
}): Record<string, string> {
  const values: Record<string, string> = {};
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

function holdsText({ input, output, contexts }: LlmJudgeContent): boolean {
  return input !== "" || output !== "" || contexts.length > 0;
}

/** Whether a run has an input, an output or a context to judge. */
export function hasJudgeContent(data: Record<string, unknown>): boolean {
  return holdsText(contentOf(data));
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

/** What the verdict tool answers, by result type. */
export type LlmJudgeVerdict =
  | { reasoning: string; result: boolean }
  | { reasoning: string; score: number }
  | { reasoning: string; label: string };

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

/** The system turn: the instructions, or a category judge's prompt alone (the task lists them). */
function systemOf({
  resultType,
  settings,
  instructions,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  instructions: string;
}): string {
  if (resultType === "pass_fail") return `${instructions}\n\n${RESULT_FRAMING}`;
  if (resultType === "category") return `${settings.prompt}${TOOL_CALL_SUFFIX}`;
  return `${settings.prompt}${TOOL_CALL_SUFFIX}${scoreRangeLine(settings)}`;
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

/** The skip of a run with no text to judge, or whose stable text the budget dropped. */
function nothingToJudge({ dropped, budget }: { dropped: boolean; budget: number }): LlmJudgeSkip {
  if (!dropped) {
    return { kind: "skip", details: "No content to evaluate", reason: "evaluator_missing_field" };
  }
  const details = `The maximum of ${budget} tokens leaves no room for the stable content`;
  return { kind: "skip", details, reason: "evaluator_input_too_large" };
}

/** The prompt's names but the content's, filled with what fits, or why no variable fits. */
function fittedValuesOf({
  resultType,
  settings,
  data,
  content,
  budget,
  sentTexts,
  pointers,
  judgeable,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
  content: LlmJudgeContent;
  budget: number;
  sentTexts: readonly string[];
  pointers: Record<string, string>;
  /** Whether the run has text to judge when none of its variables fits. */
  judgeable: boolean;
}): { kind: "fitted"; values: Record<string, string>; note: string } | LlmJudgeSkip {
  const blank: LlmJudgeContent = { input: "", output: "", contexts: [] };
  const mapped = placeholderValuesOf({ data, content: blank });
  const variables = namedVariablesOf({ prompt: settings.prompt, values: mapped });
  const names = new Set(variables.map(({ name }) => name));
  const others = {
    ...Object.fromEntries(Object.entries(mapped).filter(([name]) => !names.has(name))),
    ...pointers,
  };
  const fitted = llmJudgeFittedVariablesOf({
    variables,
    content,
    budget,
    reservedTexts: [...sentTexts, taskOf({ resultType, settings, values: others })],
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

/**
 * The judge call for one run: the evaluator's own prompt as the system turn; the stable context
 * (ADR-249), then the content and the prompt filled with it, as the user turn. Content the prompt
 * names is sent and counted once; a stable variable is sent once, in the stable block.
 */
export function llmJudgeRequestOf({
  resultType,
  settings,
  data,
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
  const system = systemOf({ resultType, settings, instructions });
  const budget = llmJudgeTokenBudgetOf({
    maxTokens: settings.maxTokens,
    model: settings.model,
    mediaTokens: media?.tokens,
  });
  const stableSections = stableOf({ data, stableVariables });
  const sectionNames = new Set(stableSections.map(({ name }) => name));
  const traceContent = contentOf(
    Object.fromEntries(Object.entries(data).filter(([name]) => !sectionNames.has(name))),
  );
  const stable = llmJudgeFittedStableOf({
    sections: stableSections,
    budget,
    reservedTexts: [system, instructions],
    perTraceContent: holdsText(traceContent),
  });
  const stableNames = new Set(stable.map(({ name }) => name));
  const perTrace = Object.fromEntries(
    Object.entries(data).filter(([name]) => !stableNames.has(name)),
  );
  const content = contentOf(perTrace);
  const hasContent = holdsText(content);
  const stableJudgeable = stable.some(({ name }) => !contextOnly.includes(name));
  const judgeable =
    stableJudgeable || hasNamedVariableText({ prompt: settings.prompt, data: perTrace });
  if (!hasContent && !judgeable) {
    const dropped = stableSections.some(({ name }) => !contextOnly.includes(name));
    return nothingToJudge({ dropped, budget });
  }
  const named = namedContentOf(settings.prompt);
  const stableText = stable.length > 0 ? stableContextTextOf(stable) : "";
  const pointers = Object.fromEntries(
    stable.map(({ name }) => [name, `"${name}" in the stable context above`]),
  );
  const filled = fittedValuesOf({
    resultType,
    settings,
    data: perTrace,
    content,
    budget,
    sentTexts: [system, stableText],
    pointers,
    judgeable: hasContent || stableJudgeable,
  });
  if (filled.kind === "skip") return filled;
  const unfilled = taskOf({ resultType, settings, values: filled.values });
  const fitted = llmJudgeFittedContentOf({
    content,
    budget,
    reservedTexts: [system, stableText, unfilled],
  });
  if (fitted.kind === "skip") return fitted;
  const values = {
    ...filled.values,
    ...contentValuesOf({ data: perTrace, content: fitted.content }),
  };
  const sections = sectionsOf({ content: fitted.content, named });
  const task = taskOf({ resultType, settings, values });
  const text = sections ? `${sections}\n\n# Task\n${task}` : `# Task\n${task}`;
  const stablePart = stableText
    ? [{ type: "text" as const, text: stableText, cacheBreakpoint: true as const }]
    : [];

  const notes = [
    ...(fitted.omittedTokens > 0 ? [llmJudgeOmissionNoteOf(fitted)] : []),
    filled.note,
  ].filter(Boolean);

  return {
    kind: "ask",
    system,
    messages: [{ role: "user", content: [...stablePart, ...(media?.parts ?? []), { type: "text", text }] }],
    schema: llmJudgeVerdictSchemaOf({ resultType, categories: settings.categories }),
    stableText,
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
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
}: {
  engine: EvaluatorJudgeEngine;
  verdict: LlmJudgeVerdict;
  costUsd: number | null;
  note?: string | undefined;
}): SingleEvaluationResult {
  const cost = costUsd === null ? {} : { cost: { amount: costUsd, currency: "USD" } };
  const details = note ? `${verdict.reasoning}\n\n${note}` : verdict.reasoning;
  const base = { status: "processed" as const, details, ...cost };
  if ("result" in verdict) {
    const raw = { ...base, passed: verdict.result, score: verdict.result ? 1 : 0 };
    return failOnApplied({ engine, result: raw });
  }
  if ("score" in verdict) return { ...base, score: verdict.score };
  return failOnApplied({ engine, result: { ...base, label: verdict.label } });
}