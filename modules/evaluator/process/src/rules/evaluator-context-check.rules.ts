/**
 * The context checks as their Python programs answer them (ADR-287): which retrieved contexts are
 * close to an expected one, with 0.5 or more counting for precision and over 0.5 for recall.
 */
import type { ContextDistance } from "@langwatch/evaluator-contract/exact-checks";

import { TEXT_DISTANCES } from "./evaluator-text-distance.rules.ts";

export type ContextCheckType =
  | "ragas/context_precision"
  | "ragas/context_recall"
  | "ragas/context_f1";

type Contexts = Readonly<{ contexts: readonly string[]; expected: readonly string[] }>;
type ContextAnswer = Readonly<{ score: number; details?: string }>;
type ContextCheckAnswer =
  | Readonly<{ kind: "answered"; answer: ContextAnswer }>
  | Readonly<{ kind: "left_to_program" }>;

/** About 20 ms of comparing. More is left to the sandbox. */
const MAX_STEPS = 5_000_000;
/** What a pair costs besides its characters. */
const STEPS_OF_A_PAIR = 60;
/** What each character costs before any pair is compared. */
const STEPS_OF_A_CHARACTER = 5;

/** What the program answers with no pair to compare. */
const NOTHING_TO_COMPARE = {
  "ragas/context_precision": ({ contexts, expected }: Contexts): ContextAnswer => {
    if (contexts.length > 0) {
      return { score: 0, details: "No contexts expected, yet some were retrieved, precision is 0" };
    }
    if (expected.length > 0) return { score: 0, details: "No contexts retrieved, precision is 0" };
    return {
      score: 1,
      details:
        "No contexts retrieved, but also no contexts expected, so that's a perfect precision of 1",
    };
  },
  "ragas/context_recall": ({ contexts, expected }: Contexts): ContextAnswer => {
    if (expected.length > 0) return { score: 0, details: "No contexts retrieved, recall is 0" };
    return {
      score: 1,
      details:
        contexts.length > 0
          ? "No contexts expected, meaning nothing was missing, so that's a perfect recall of 1"
          : "No contexts retrieved, but also no contexts expected, so that's a perfect recall of 1",
    };
  },
  "ragas/context_f1": ({ contexts, expected }: Contexts): ContextAnswer =>
    f1Of({
      precision: contexts.length > 0 || expected.length > 0 ? 0 : 1,
      recall: expected.length > 0 ? 0 : 1,
    }),
} as const;

/** Average precision: a relevant context counts more the earlier it was retrieved. */
function precisionOf(relevant: readonly boolean[]): number {
  let hits = 0;
  let sum = 0;
  relevant.forEach((isRelevant, at) => {
    if (!isRelevant) return;
    hits++;
    sum += hits / (at + 1);
  });
  return sum / (hits + 1e-10);
}

/** A number from 0 to 1 as Python writes it: 1.0 for a whole one, 5e-05 for one under 0.0001. */
function pythonFloat(value: number): string {
  if (Number.isInteger(value)) return value.toFixed(1);
  return value < 1e-4 ? value.toExponential().replace(/-(\d)$/, "-0$1") : String(value);
}

function f1Of({ precision, recall }: { precision: number; recall: number }): ContextAnswer {
  const both = precision + recall;
  return {
    score: both > 0 ? (2 * (precision * recall)) / both : 0,
    details: `Precision: ${pythonFloat(precision)}, Recall: ${pythonFloat(recall)}`,
  };
}

/** Whether comparing every pair passes the limit, found without looking at more pairs than it. */
function takesLong({
  contexts,
  expected,
  steps,
}: Contexts & { steps: (a: number, b: number) => number }): boolean {
  if (contexts.length * expected.length * STEPS_OF_A_PAIR > MAX_STEPS) return true;
  const characters = [...contexts, ...expected].reduce((sum, text) => sum + text.length, 0);
  let needed = characters * STEPS_OF_A_CHARACTER;
  for (const a of contexts) {
    for (const b of expected) {
      needed += STEPS_OF_A_PAIR + steps(a.length, b.length);
      if (needed > MAX_STEPS) return true;
    }
  }
  return false;
}

/** The program's answer on these contexts, unless comparing them would take long. */
export function contextCheckAnswerOf({
  evaluatorType,
  distance,
  contexts,
  expected,
}: Contexts & { evaluatorType: ContextCheckType; distance: ContextDistance }): ContextCheckAnswer {
  if (contexts.length === 0 || expected.length === 0) {
    return { kind: "answered", answer: NOTHING_TO_COMPARE[evaluatorType]({ contexts, expected }) };
  }
  const { similarity, steps } = TEXT_DISTANCES[distance];
  if (takesLong({ contexts, expected, steps })) return { kind: "left_to_program" };

  const wanted = expected.map((text) => Array.from(text));
  const closeness = contexts.map((text) => {
    const context = Array.from(text);
    return wanted.map((other) => similarity(context, other));
  });
  const precision = precisionOf(closeness.map((row) => row.some((close) => close >= 0.5)));
  if (evaluatorType === "ragas/context_precision") {
    return { kind: "answered", answer: { score: precision } };
  }
  const found = expected.filter((_, at) => closeness.some((row) => (row[at] ?? 0) > 0.5));
  const recall = found.length / expected.length;
  if (evaluatorType === "ragas/context_recall") {
    return { kind: "answered", answer: { score: recall } };
  }
  return { kind: "answered", answer: f1Of({ precision, recall }) };
}
