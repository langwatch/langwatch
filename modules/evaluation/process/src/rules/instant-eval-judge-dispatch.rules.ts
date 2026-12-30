/**
 * Which evaluations Instant Evals answers, and what their mapped data reads as (ADR-174
 * decisions 1 and 11): an LLM judge whose model is a decision model, never any other evaluator.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";
import {
  isDecisionModelId,
  isJudgeRoutedModelId,
  isOwnDecisionModelId,
  LANGWATCH_EVALS_MODEL_ID,
} from "@langwatch/model-provider-contract";

import {
  INSTANT_EVAL_CONTENT_KEYS,
  INSTANT_EVAL_PROMPT_PLACEHOLDER,
  type InstantEvalJudge,
  type InstantEvalJudgeInputs,
  type InstantEvalNamedInput,
} from "./instant-eval-judge-question.rules.ts";

/**
 * The judge Instant Evals answers for these settings, or `runs_as_today` for any other. Any
 * decision model id means Instant Evals. Only an own pick is carried, as an override the
 * resolver weighs; a hosted id only says whether the judge router may answer (ADR-190).
 * @see dev/docs/adr/182-instant-evals-decision-model-is-a-default-model-column.md
 */
export function instantEvalJudgeOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Record<string, unknown> | undefined;
}):
  | {
      kind: "instant_eval";
      judge: InstantEvalJudge;
      decisionModel?: string | undefined;
      isRoutable?: true;
    }
  | { kind: "runs_as_today" } {
  if (!settings) return { kind: "runs_as_today" };
  const { model } = settings;
  if (typeof model !== "string" || !isDecisionModelId(model)) return { kind: "runs_as_today" };
  const picked = instantEvalJudgePickOf(model);

  const prompt = textOr({
    value: settings.prompt,
    fallback: defaultOf({ evaluatorType, key: "prompt" }),
  });
  switch (evaluatorType) {
    case "langevals/llm_boolean":
      return {
        kind: "instant_eval",
        ...picked,
        judge: { evaluatorType, settings: { prompt } },
      };
    case "langevals/llm_score":
      return {
        kind: "instant_eval",
        ...picked,
        judge: {
          evaluatorType,
          settings: {
            prompt,
            ...(typeof settings.min === "number" ? { min: settings.min } : {}),
            ...(typeof settings.max === "number" ? { max: settings.max } : {}),
          },
        },
      };
    case "langevals/llm_category": {
      const saved = findCategories(settings.categories);
      const categories =
        saved.length > 0 ? saved : findCategories(defaultOf({ evaluatorType, key: "categories" }));
      return {
        kind: "instant_eval",
        ...picked,
        judge: { evaluatorType, settings: { prompt, categories } },
      };
    }
    default:
      return { kind: "runs_as_today" };
  }
}

/** Whether Instant Evals answer this evaluator type on LangWatch Evals: the LLM-as-judge types. */
export function runsLangWatchEvals(evaluatorType: string): boolean {
  const settings = { model: LANGWATCH_EVALS_MODEL_ID };
  return instantEvalJudgeOf({ evaluatorType, settings }).kind === "instant_eval";
}

/**
 * An own model is carried for the resolver; LangWatch Evals (preview) only marks the judge as
 * routable.
 */
export function instantEvalJudgePickOf(model: string): {
  decisionModel?: string;
  isRoutable?: true;
} {
  if (isOwnDecisionModelId(model)) return { decisionModel: model };
  if (isJudgeRoutedModelId(model)) return { isRoutable: true };
  return {};
}

/** A setting's generated default, read loosely: the generated map types each default per field. */
function defaultOf({ evaluatorType, key }: { evaluatorType: string; key: string }): unknown {
  const definition = AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS];
  const settings = definition?.settings as Record<string, { default?: unknown }> | undefined;
  return settings?.[key]?.default;
}

/** The judge's mapped fields as text: structured values as JSON, each context as its text. */
export function instantEvalJudgeInputsOf({
  data,
  prompt,
}: {
  data: Record<string, unknown>;
  /** The judge's prompt: a variable it names, such as `{{conversation}}`, is read too. */
  prompt: string;
}): InstantEvalJudgeInputs {
  const contexts = contextsOf(data.contexts);
  const content: InstantEvalJudgeInputs = {
    ...(data.input === undefined || data.input === null ? {} : { input: textOf(data.input) }),
    ...(data.output === undefined || data.output === null ? {} : { output: textOf(data.output) }),
    ...(contexts.length === 0 ? {} : { contexts }),
  };
  const named = namedInputsOf({ data, prompt });
  const texts = [content.input, content.output, ...contexts, ...named.map(({ text }) => text)];
  const isBlank = texts.every((text) => !text?.trim());
  const read = isBlank ? unnamedConversationOf(data) : named;
  return { ...content, ...(read.length === 0 ? {} : { named: read }) };
}

/** The transcript of a conversation the prompt never names: the only text there is to judge. */
function unnamedConversationOf({ conversation }: Record<string, unknown>): InstantEvalNamedInput[] {
  return typeof conversation === "string" && conversation.trim()
    ? [{ name: "conversation", text: conversation }]
    : [];
}

/** Each variable the prompt names, once, in prompt order, that the mapped data holds. */
function namedInputsOf({
  data,
  prompt,
}: {
  data: Record<string, unknown>;
  prompt: string;
}): InstantEvalNamedInput[] {
  const names = new Set(
    [...prompt.matchAll(INSTANT_EVAL_PROMPT_PLACEHOLDER)].map(([, name]) => name ?? ""),
  );
  return [...names].flatMap((name) => {
    if (!name || INSTANT_EVAL_CONTENT_KEYS.includes(name) || !Object.hasOwn(data, name)) return [];
    const value = data[name];
    return value === undefined || value === null ? [] : [{ name, text: textOf(value) }];
  });
}

function textOr({ value, fallback }: { value: unknown; fallback: unknown }): string {
  if (typeof value === "string" && value.trim()) return value;
  return typeof fallback === "string" ? fallback : "";
}

function findCategories(value: unknown): { name: string; description: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((category: unknown) => {
    if (!category || typeof category !== "object") return [];
    const { name, description } = category as { name?: unknown; description?: unknown };
    if (typeof name !== "string") return [];
    return [{ name, description: typeof description === "string" ? description : "" }];
  });
}

/** A present mapped value as text; the caller leaves absent ones out. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function contextsOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const items: unknown[] = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => {
    if (item === undefined || item === null) return [];
    if (typeof item === "string") return [item];
    const content = (item as { content?: unknown }).content;
    return [typeof content === "string" ? content : JSON.stringify(item)];
  });
}
