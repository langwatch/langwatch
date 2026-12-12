import { convertTo } from "@langwatch/dataset-contract";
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
import type { JudgeMessage } from "@langwatch/model-provider-contract";
import { z } from "zod";

import {
  type LlmJudgeContent,
  llmJudgeFittedContentOf,
  llmJudgeOmissionNoteOf,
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
  };
}

/** `{{name}}` in the prompt filled with the mapped value of that name; unknown names stay. */
function filledPrompt({ prompt, data }: { prompt: string; data: Record<string, unknown> }): string {
  return prompt.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (whole, name: string) => {
    if (!Object.hasOwn(data, name)) return whole;
    const value = data[name];
    if (value === undefined || value === null) return "";
    return typeof value === "string" ? value : JSON.stringify(value);
  });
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

/** The task as the judge reads it: the filled prompt, with what each result type asks. */
function taskOf({
  resultType,
  settings,
  data,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
}): string {
  const prompt = filledPrompt({ prompt: settings.prompt, data });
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

/** The content sections, in langevals' order: input, output, then numbered contexts. */
function sectionsOf({ input, output, contexts }: LlmJudgeContent): string {
  const sections = [
    ...(input ? [`# Input\n${input}`] : []),
    ...(output ? [`# Output\n${output}`] : []),
    ...(contexts.length > 0
      ? [`# Contexts\n${contexts.map((context, index) => `${index + 1}. ${context}`).join("\n")}`]
      : []),
  ];
  return sections.join("\n\n");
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
      reasoning: REASONING,
      score: z.number().describe("The final score the instructions ask for."),
    });
  }
  const [first, ...rest] = categories.map((category) => category.name);
  return z.object({
    reasoning: REASONING,
    label: z.enum([first ?? "", ...rest]).describe("The one category the content falls in."),
  });
}

/** What the verdict tool answers, by result type. */
export type LlmJudgeVerdict =
  | { reasoning: string; result: boolean }
  | { reasoning: string; score: number }
  | { reasoning: string; label: string };

/** One judge call, or why there is nothing to ask. */
export type LlmJudgeRequest =
  | {
      kind: "ask";
      system: string;
      messages: JudgeMessage[];
      schema: z.ZodType<LlmJudgeVerdict>;
      /** What the judge did not see when the content was cut to the max tokens. */
      note?: string | undefined;
    }
  | { kind: "skip"; details: string };

/** The judge call for one run: the prompt as the system turn, the mapped data as the user turn. */
export function llmJudgeRequestOf({
  resultType,
  settings,
  data,
}: {
  resultType: EvaluatorJudgeResultType;
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
}): LlmJudgeRequest {
  if (resultType === "category" && settings.categories.length === 0) {
    return { kind: "skip", details: "The category judge lists no categories to answer with" };
  }
  const content = contentOf(data);
  if (!content.input && !content.output && content.contexts.length === 0) {
    return { kind: "skip", details: "No content to evaluate" };
  }
  const task = taskOf({ resultType, settings, data });
  const system = resultType === "pass_fail" ? `${task}\n\n${RESULT_FRAMING}` : task;
  const fitted = llmJudgeFittedContentOf({
    content,
    maxTokens: settings.maxTokens,
    reservedTexts: [system, task],
  });
  if (fitted.kind === "skip") return fitted;
  const text = `${sectionsOf(fitted.content)}\n\n# Task\n${task}`;

  return {
    kind: "ask",
    system,
    messages: [{ role: "user", content: [{ type: "text", text }] }],
    schema: llmJudgeVerdictSchemaOf({ resultType, categories: settings.categories }),
    ...(fitted.omittedTokens > 0 ? { note: llmJudgeOmissionNoteOf(fitted) } : {}),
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
