/**
 * What a judge reads of the results people corrected before it judges the next one: the newest
 * examples that fit in a quarter of its room, each with the answer it should have had (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import {
  judgeExamplesOf,
  judgeSettingsOfConfig,
  keptJudgeExamplesOf,
  type Evaluator,
  type EvaluatorJudgeEngine,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import type { JudgeMessage } from "@langwatch/model-provider-contract";
import { estimateTokensFromBytes } from "@langwatch/trace-contract";

import type { LlmJudgeSingleVerdict } from "./evaluation-llm-judge.rules.ts";
import { reviewedJudgeOf } from "./evaluation-review.rules.ts";

/** A judge without its examples. */
function engineWithoutExamples(engine: EvaluatorJudgeEngine): EvaluatorJudgeEngine {
  const { examples: _held, ...judge } = engine;
  return judge;
}

/** A draft's judge with the saved evaluator's examples it can still answer, as a save does. */
export function engineTaughtBy({
  engine,
  settings,
  evaluator,
}: {
  engine: EvaluatorJudgeEngine;
  settings: unknown;
  evaluator: Evaluator;
}): EvaluatorJudgeEngine {
  const judge = reviewedJudgeOf(evaluator);
  const { resultType } = engine;
  return {
    ...engineWithoutExamples(engine),
    ...keptJudgeExamplesOf({
      examples: judge.kind === "judge" ? judge.engine.examples : undefined,
      resultType,
      settings: judgeSettingsOfConfig({ resultType, config: { settings } }),
    }),
  };
}

/** The share of what a judge can read that its examples may take. */
const EXAMPLES_SHARE = 0.25;
/** What the judge reads as the reasoning when the person who corrected a result left no note. */
const NO_NOTE = "Corrected by a reviewer.";

/** `user_query` as `User query`, the way a judged section is labelled. */
function labelOf(name: string): string {
  const words = name.replace(/[_.]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function sectionsOf({ variables }: JudgeExample): string {
  return Object.entries(variables)
    .map(([name, text]) => `# ${labelOf(name)}\n${text}`)
    .join("\n\n");
}

/**
 * The answer the judge itself should have given, or none it could give. A judge that fails on
 * "true" is taught to answer true where the reviewer said the result should have failed.
 */
function answersOf({
  engine,
  example: { expected, note },
}: {
  engine: EvaluatorJudgeEngine;
  example: JudgeExample;
}): LlmJudgeSingleVerdict[] {
  const reasoning = note || NO_NOTE;
  if (expected.passed !== undefined && engine.resultType === "pass_fail") {
    const failsOnTrue = engine.failOn?.includes("true") ?? false;
    return [{ reasoning, result: failsOnTrue ? !expected.passed : expected.passed }];
  }
  if (expected.score !== undefined && engine.resultType === "score") {
    return [{ reasoning, score: expected.score }];
  }
  if (expected.label !== undefined && engine.resultType === "category") {
    return [{ reasoning, label: expected.label }];
  }
  return [];
}

type Taught = { text: string; answer: LlmJudgeSingleVerdict };

/** The examples the judge can answer, oldest first, each as its text and its answer. */
function taughtOf(engine: EvaluatorJudgeEngine): Taught[] {
  return judgeExamplesOf(engine).flatMap((example) =>
    answersOf({ engine, example }).map((answer) => ({ text: sectionsOf(example), answer })),
  );
}

/** The newest that fit `room`, oldest first; an older one never outlives a newer. */
function newestWithin<Item extends { size: number }>({
  items,
  room,
}: {
  items: readonly Item[];
  room: number;
}): Item[] {
  const kept: Item[] = [];
  let left = room;
  for (const item of items.toReversed()) {
    if (item.size > left) break;
    kept.unshift(item);
    left -= item.size;
  }
  return kept;
}

/** The turns an LLM judge reads before the one it judges, and the tokens they take. */
export function llmJudgeExampleTurnsOf({
  engine,
  budget,
  isScored = true,
}: {
  engine: EvaluatorJudgeEngine;
  /** The tokens the whole call may take. */
  budget: number;
  /** False for a judge that lists its verdicts: it never gives the answer an example holds. */
  isScored?: boolean;
}): { messages: JudgeMessage[]; tokens: number } {
  if (!isScored) return { messages: [], tokens: 0 };
  const items = taughtOf(engine).map(({ text, answer }) => {
    const reply = JSON.stringify(answer);
    return { text, reply, size: estimateTokensFromBytes(text) + estimateTokensFromBytes(reply) };
  });
  const kept = newestWithin({ items, room: Math.floor(budget * EXAMPLES_SHARE) });
  return {
    messages: kept.flatMap(({ text, reply }): JudgeMessage[] => [
      { role: "user", content: [{ type: "text", text }] },
      { role: "assistant", content: reply },
    ]),
    tokens: kept.reduce((sum, { size }) => sum + size, 0),
  };
}

const DECISION_EXAMPLES_SEPARATOR = "\n\n---\n\n";
const DECISION_EXAMPLES_HEADING =
  "Earlier results a reviewer corrected, each with the answer it should have had:";

/** The bytes a text takes inside the JSON of a request, its own quotes left out. */
function jsonBytesOf(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length - 2;
}

function saidOf({
  answer,
  askedScoreOf,
}: {
  answer: LlmJudgeSingleVerdict;
  askedScoreOf: (score: number) => number;
}): string {
  if ("result" in answer) return String(answer.result);
  return "label" in answer ? answer.label : String(askedScoreOf(answer.score));
}

/** The examples a decision model reads after its instructions; empty when it has none. */
export function decisionExamplesTextOf({
  engine,
  roomBytes,
  askedScoreOf,
}: {
  engine: EvaluatorJudgeEngine;
  /** The bytes the whole request may take. */
  roomBytes: number;
  /** A score on the judge's own range as the question's scale asks it. */
  askedScoreOf: (score: number) => number;
}): string {
  const items = taughtOf(engine).map(({ text, answer }) => {
    const block = `${text}\n\n# Answer\n${saidOf({ answer, askedScoreOf })}\n\n# Why\n${answer.reasoning}`;
    return { block, size: jsonBytesOf(DECISION_EXAMPLES_SEPARATOR + block) };
  });
  const room = Math.floor(roomBytes * EXAMPLES_SHARE) - jsonBytesOf(DECISION_EXAMPLES_HEADING);
  const kept = newestWithin({ items, room });
  if (kept.length === 0) return "";
  return [DECISION_EXAMPLES_HEADING, ...kept.map(({ block }) => block)].join(
    DECISION_EXAMPLES_SEPARATOR,
  );
}
