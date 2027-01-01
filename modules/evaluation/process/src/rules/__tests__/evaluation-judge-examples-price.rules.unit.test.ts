/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import {
  judgeExamplesBytesOf,
  type EvaluatorJudgeEngine,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  decisionExamplesTextOf,
  llmJudgeExampleTurnsOf,
} from "../evaluation-judge-examples.rules.ts";

const bytesOf = (text: string) => new TextEncoder().encode(text).length;
const ROOM = 100_000_000;

const examplesOf = (overrides: Partial<JudgeExample>): JudgeExample[] =>
  Array.from({ length: 8 }, (_, index) => ({
    annotationId: `annotation-${index}`,
    variables: { input: "Where is it?", output: "Try looking harder." },
    expected: { passed: false },
    note: "",
    ...overrides,
  }));

const CASES: [string, EvaluatorJudgeEngine["resultType"], JudgeExample[]][] = [
  ["short texts and no note", "pass_fail", examplesOf({})],
  ["empty names and texts", "score", examplesOf({ variables: { a: "" }, expected: { score: 4 } })],
  [
    "quotes, new lines and other scripts",
    "category",
    examplesOf({
      variables: { über_frage: '"\n\t\\\u0001'.repeat(300), output: "返品したい 😀".repeat(200) },
      expected: { label: 'needs "human"' },
      note: 'He said "no"\n'.repeat(50),
    }),
  ],
  [
    "many variables",
    "pass_fail",
    examplesOf({
      variables: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`part_${i}`, "x"])),
    }),
  ],
];

describe("given the bytes a judge's examples are priced at", () => {
  /** @scenario "The examples a judge reads are priced" */
  it.each(CASES)("are no fewer than the call carries, with %s", (_, resultType, examples) => {
    const priced = judgeExamplesBytesOf(examples);
    const turns = llmJudgeExampleTurnsOf({
      engine: { kind: "llm_judge", resultType, examples },
      budget: ROOM,
    });
    const asked = decisionExamplesTextOf({
      engine: { kind: "decision", resultType, examples },
      roomBytes: ROOM,
      askedScoreOf: (score) => score,
    });

    expect(turns.messages).toHaveLength(16);
    const read = turns.messages.flatMap(({ content }) =>
      typeof content === "string"
        ? [content]
        : content.map((part) => ("text" in part ? part.text : "")),
    );
    expect(priced).toBeGreaterThanOrEqual(bytesOf(read.join("")));
    expect(priced).toBeGreaterThanOrEqual(bytesOf(JSON.stringify(asked)));
  });

  it("are none for a judge without examples", () => {
    expect(judgeExamplesBytesOf([])).toBe(0);
  });
});
