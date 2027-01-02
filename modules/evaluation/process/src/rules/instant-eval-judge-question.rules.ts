/**
 * Turns an LLM judge's settings into its Instant Evals verdict question and the text it reads
 * (ADR-174 decisions 2 to 5, extra questions ADR-240), and maps a score back onto its range.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  judgeCategoryNamesOf,
  type EvaluatorJudgeEngine,
  type Evaluators,
} from "@langwatch/evaluator-contract";
import {
  estimateJudgedTextTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  type InstantEvalClassifierLimits,
  type InstantEvalQuestion,
  type InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import { cutToEstimatedTokensKeepingEnds } from "@langwatch/trace-contract";

import { isEmptyValue } from "./evaluation-empty-field.rules.ts";
import { decisionExamplesTextOf } from "./evaluation-judge-examples.rules.ts";

/** The one question a judge call asks; its verdict is read back by this id. */
export const INSTANT_EVAL_JUDGE_QUESTION_ID = "judge";

/** What a boolean judge's two sides are, in that order: the prompt keeps its polarity. */
const BOOLEAN_CRITERIA = [
  "the instructions call for true",
  "the instructions call for false",
] as const;

/** The scale a range is asked on when it cannot be asked directly. */
const TEN_LEVELS = { min: 1, max: 10 } as const;

/** A score judge saved before the range setting existed reads as the default prompt's 0 to 1. */
const DEFAULT_SCORE_RANGE = { min: 0, max: 1 } as const;

type SettingsOf<T extends keyof Evaluators> = Evaluators[T]["settings"];

/** The three LLM judges Instant Evals can answer, with the generated settings each one reads. */
export type InstantEvalJudge =
  | {
      readonly evaluatorType: "langevals/llm_boolean";
      readonly settings: Pick<SettingsOf<"langevals/llm_boolean">, "prompt">;
    }
  | {
      readonly evaluatorType: "langevals/llm_score";
      readonly settings: Pick<SettingsOf<"langevals/llm_score">, "prompt" | "min" | "max">;
    }
  | {
      readonly evaluatorType: "langevals/llm_category";
      readonly settings: Pick<SettingsOf<"langevals/llm_category">, "prompt" | "categories">;
    };

/** What the judge's mappings resolved to for one trace. */
export interface InstantEvalJudgeInputs {
  readonly input?: string;
  readonly output?: string;
  readonly contexts?: readonly string[];
  /** Other variables the prompt names, such as a conversation transcript, in prompt order. */
  readonly named?: readonly InstantEvalNamedInput[];
}

/** One `{{name}}` the prompt names, other than input, output and contexts, with its text. */
export interface InstantEvalNamedInput {
  readonly name: string;
  readonly text: string;
}

/** `{{name}}` in a prompt, as the LLM judge reads it. */
export const INSTANT_EVAL_PROMPT_PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

/** The mapped fields that are written as their own sections, never as named variables. */
export const INSTANT_EVAL_CONTENT_KEYS: readonly string[] = ["input", "output", "contexts"];

type InstantEvalJudgeRequest =
  | {
      readonly kind: "ask";
      /** The verdict question. */
      readonly question: InstantEvalQuestion;
      /** Every question the request asks: the verdict question first, then any extra ones. */
      readonly questions: readonly InstantEvalQuestion[];
      readonly text: string;
      /**
       * Set when a section was cut to fit the questions' room: the text's size before and after,
       * in the judge's estimated tokens. The judge sees only the cut text, so it cannot tell.
       */
      readonly fitting?: InstantEvalTextFitting;
    }
  | { readonly kind: "nothing_to_judge" }
  /** The questions leave no room for any text: judging would read nothing. */
  | { readonly kind: "no_room_for_text" };

/** Whether there is nothing to judge: every text is blank and a list is the text `[]` at most. */
function areJudgeInputsEmpty({
  input,
  output,
  contexts = [],
  named = [],
}: InstantEvalJudgeInputs): boolean {
  const read = [
    { field: "input", value: input },
    { field: "output", value: output },
    ...contexts.map((value) => ({ field: "contexts", value })),
    ...named.map(({ name, text }) => ({ field: name, value: text })),
  ];
  return read.every(({ field, value = "" }) => isEmptyValue({ field, value }));
}

/** The score range a judge's settings name, with unset bounds read as 0 to 1. */
type InstantEvalJudgeScoreRange = Pick<SettingsOf<"langevals/llm_score">, "min" | "max">;

export function buildInstantEvalJudgeRequest({
  judge,
  inputs,
  extraQuestions = [],
  examplesOf,
  limits = INSTANT_EVAL_CLASSIFIER_LIMITS,
}: {
  judge: InstantEvalJudge;
  inputs: InstantEvalJudgeInputs;
  /** Asked in the same request after the verdict question (ADR-240). */
  extraQuestions?: readonly InstantEvalQuestion[];
  /** The judge whose corrected results the verdict question carries (ADR-283). */
  examplesOf?: EvaluatorJudgeEngine | undefined;
  limits?: InstantEvalClassifierLimits;
}): InstantEvalJudgeRequest {
  const sections = sectionsOf(inputs);
  if (sections.length === 0 || areJudgeInputsEmpty(inputs)) return { kind: "nothing_to_judge" };
  const examples = examplesOf ? examplesTextOf({ engine: examplesOf, judge, limits }) : "";
  const question = instantEvalVerdictQuestionOf({ judge, named: inputs.named ?? [], examples });
  const questions = [question, ...extraQuestions];
  const roomBytes = instantEvalJudgeTextRoomBytes({ questions, limits });
  if (roomBytes === 0) return { kind: "no_room_for_text" };
  const { text, isCut } = fitSections({ sections, roomBytes });
  if (!isCut) return { kind: "ask", question, questions, text };
  const fitting: InstantEvalTextFitting = {
    originalTokens: estimateJudgedTextTokens({ text: joinSections(sections), limits }),
    fittedTokens: estimateJudgedTextTokens({ text, limits }),
  };
  return { kind: "ask", question, questions, text, fitting };
}

/**
 * Bytes of text the questions leave room for, at the densest ratio the classifier channel fits
 * at, so the channel never cuts the joined text again and loses a section's end.
 */
export function instantEvalJudgeTextRoomBytes({
  questions,
  limits = INSTANT_EVAL_CLASSIFIER_LIMITS,
}: {
  questions: readonly InstantEvalQuestion[];
  limits?: InstantEvalClassifierLimits;
}): number {
  const questionTokens = Math.ceil(
    byteLength(JSON.stringify(questions)) / limits.fitBytesPerInputToken,
  );
  const tokens = limits.stateTokens - limits.reserveTokens - questionTokens;
  return Math.max(0, Math.floor(tokens * limits.fitBytesPerInputToken));
}

/** A score answered on the scale it was asked, back on the judge's own range (decision 4). */
export function scoreOnJudgeRange({
  answer,
  range,
}: {
  answer: number;
  range: InstantEvalJudgeScoreRange;
}): number {
  const { min, max } = rangeOf(range);
  if (isAskedDirectly({ min, max })) return answer;
  const mapped =
    min + ((answer - TEN_LEVELS.min) / (TEN_LEVELS.max - TEN_LEVELS.min)) * (max - min);
  return isFractionScale({ min, max }) || !isWholeRange({ min, max }) ? mapped : Math.round(mapped);
}

/** A score on the judge's own range as the scale it is asked on, the inverse of the above. */
function askedScoreOf({
  score,
  range,
}: {
  score: number;
  range: InstantEvalJudgeScoreRange;
}): number {
  const { min, max } = rangeOf(range);
  if (isAskedDirectly({ min, max }) || max <= min) return score;
  const share = Math.min(1, Math.max(0, (score - min) / (max - min)));
  return Math.round(TEN_LEVELS.min + share * (TEN_LEVELS.max - TEN_LEVELS.min));
}

function examplesTextOf({
  engine,
  judge,
  limits,
}: {
  engine: EvaluatorJudgeEngine;
  judge: InstantEvalJudge;
  limits: InstantEvalClassifierLimits;
}): string {
  return decisionExamplesTextOf({
    engine,
    roomBytes: limits.stateTokens * limits.fitBytesPerInputToken,
    askedScoreOf: (score) =>
      judge.evaluatorType === "langevals/llm_score"
        ? askedScoreOf({ score, range: judge.settings })
        : score,
  });
}

/** The verdict question a judge's settings ask, over the named inputs its text carries. */
export function instantEvalVerdictQuestionOf({
  judge,
  named,
  examples = "",
}: {
  judge: InstantEvalJudge;
  named: readonly InstantEvalNamedInput[];
  /** The judge's corrected results, written after its prompt (ADR-283). */
  examples?: string;
}): InstantEvalQuestion {
  const id = INSTANT_EVAL_JUDGE_QUESTION_ID;
  const asked = pointedAtSections({ prompt: judge.settings.prompt, named });
  const instructions = examples ? `${asked}\n\n${examples}` : asked;
  switch (judge.evaluatorType) {
    case "langevals/llm_boolean":
      return { id, kind: "boolean", instructions, criteria: BOOLEAN_CRITERIA };
    case "langevals/llm_score":
      return { id, kind: "score", instructions, range: askedRangeOf(judge.settings) };
    case "langevals/llm_category":
      return { id, kind: "category", instructions, options: answersOnceOf(judge.settings) };
  }
}

/** Whether a category judge names no answer: every name it lists is blank. */
export function isWithoutAnswers(judge: InstantEvalJudge): boolean {
  if (judge.evaluatorType !== "langevals/llm_category") return false;
  return judgeCategoryNamesOf(judge.settings).length === 0;
}

/** Each answer name once, as the classifier reads a repeat: first place, last description. */
function answersOnceOf({ categories }: Pick<SettingsOf<"langevals/llm_category">, "categories">) {
  return [...new Map(categories.map((category) => [category.name, category])).values()];
}

/** A named variable the text carries reads as a pointer to its section, never as raw braces. */
function pointedAtSections({
  prompt,
  named,
}: {
  prompt: string;
  named: readonly InstantEvalNamedInput[];
}): string {
  const carried = new Set(named.filter(({ text }) => text.trim() !== "").map(({ name }) => name));
  return prompt.replace(INSTANT_EVAL_PROMPT_PLACEHOLDER, (whole, name: string) =>
    carried.has(name) ? `the ${sectionLabelOf(name).toLowerCase()} below` : whole,
  );
}

/** `conversation` as `Conversation`, `user_query` as `User query`. */
function sectionLabelOf(name: string): string {
  const words = name.replace(/[_.]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function askedRangeOf(settings: InstantEvalJudgeScoreRange): { min: number; max: number } {
  const range = rangeOf(settings);
  return isAskedDirectly(range) ? range : { ...TEN_LEVELS };
}

function rangeOf(range: InstantEvalJudgeScoreRange): { min: number; max: number } {
  return { min: range.min ?? DEFAULT_SCORE_RANGE.min, max: range.max ?? DEFAULT_SCORE_RANGE.max };
}

/** Whole bounds, at most the classifier's ten levels, and not the 0 to 1 fraction scale. */
function isAskedDirectly(range: { min: number; max: number }): boolean {
  return (
    !isFractionScale(range) &&
    isWholeRange(range) &&
    range.max > range.min &&
    range.max - range.min + 1 <= INSTANT_EVAL_CLASSIFIER_LIMITS.maxScoreLevels
  );
}

function isFractionScale({ min, max }: { min: number; max: number }): boolean {
  return min === DEFAULT_SCORE_RANGE.min && max === DEFAULT_SCORE_RANGE.max;
}

function isWholeRange({ min, max }: { min: number; max: number }): boolean {
  return Number.isInteger(min) && Number.isInteger(max);
}

interface Section {
  readonly label: string;
  readonly body: string;
}

/** The labels langevals `build_content_parts` writes, so a prompt can still point at them. */
function sectionsOf({ input, output, contexts, named }: InstantEvalJudgeInputs): Section[] {
  const sections: Section[] = [];
  if (input?.trim()) sections.push({ label: "Input", body: input });
  if (output?.trim()) sections.push({ label: "Output", body: output });
  const kept = (contexts ?? []).filter((context) => context.trim());
  if (kept.length > 0) {
    sections.push({
      label: "Contexts",
      body: kept.map((context, index) => `${index + 1}. ${context}`).join("\n"),
    });
  }
  for (const { name, text } of named ?? []) {
    if (text.trim()) sections.push({ label: sectionLabelOf(name), body: text });
  }
  return sections;
}

const SECTION_SEPARATOR = "\n\n";

/**
 * Shares the room fairly, smallest section first: a section under its share stays whole and
 * leaves the rest to the others, so a long input never pushes out a short output.
 */
function fitSections({ sections, roomBytes }: { sections: Section[]; roomBytes: number }): {
  text: string;
  isCut: boolean;
} {
  const headers = sections.map(headerOf);
  const overhead =
    headers.reduce((sum, header) => sum + byteLength(header), 0) +
    byteLength(SECTION_SEPARATOR) * (sections.length - 1);
  let remaining = Math.max(0, roomBytes - overhead);

  const bySize = sections
    .map((section, index) => ({ index, bytes: byteLength(section.body) }))
    .toSorted((a, b) => a.bytes - b.bytes);
  const allowance = new Map<number, number>();
  bySize.forEach(({ index, bytes }, position) => {
    const share = Math.floor(remaining / (bySize.length - position));
    const given = Math.min(bytes, share);
    allowance.set(index, given);
    remaining -= given;
  });

  let isCut = false;
  const text = sections
    .map((section, index) => {
      const body = cutToEstimatedTokensKeepingEnds({
        text: section.body,
        maxTokens: allowance.get(index) ?? 0,
        bytesPerToken: 1,
      });
      if (body !== section.body) isCut = true;
      return `${headers[index]}${body}`;
    })
    .join(SECTION_SEPARATOR);
  return { text, isCut };
}

/** The sections whole, as they would read with room for all of them. */
function joinSections(sections: Section[]): string {
  return sections.map((section) => `${headerOf(section)}${section.body}`).join(SECTION_SEPARATOR);
}

function headerOf({ label }: Section): string {
  return `# ${label}\n`;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
