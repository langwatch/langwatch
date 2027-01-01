/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { DEFAULT_JUDGE, type JudgeDraft } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import { verdictReadingOf } from "../judge-verdict.ts";

function pickedOf(evaluatorType: string): JudgeDraft {
  const config = { evaluatorType, settings: {} };
  const saved = { id: "evaluator_1", name: "Saved", type: "evaluator", config };
  return { ...DEFAULT_JUDGE, engine: "specialised", saved };
}

describe("Feature: How to judge, Test it and Save in the online evaluation editor", () => {
  /** @scenario "A picked evaluator that a judge model answers counts as a judge in Test it" */
  it.each([
    { evaluatorType: "ragas/faithfulness", asksJudge: true },
    { evaluatorType: "langevals/off_topic", asksJudge: true },
    { evaluatorType: "langevals/exact_match", asksJudge: false },
  ])("reads asksJudge $asksJudge for a picked $evaluatorType", ({ evaluatorType, asksJudge }) => {
    expect(verdictReadingOf(pickedOf(evaluatorType))).toMatchObject({ asksJudge });
  });

  /** @scenario "Test it says a cost is not known when the judge's provider bills it" */
  it("counts topics as answered by a model", () => {
    const judge: JudgeDraft = { ...DEFAULT_JUDGE, engine: "topics" };
    expect(verdictReadingOf(judge)).toMatchObject({ asksJudge: true });
  });

  /** @scenario "A picked evaluator that a judge model answers counts as a judge in Test it" */
  it("asks no judge while no evaluator is picked", () => {
    const judge: JudgeDraft = { ...DEFAULT_JUDGE, engine: "specialised", saved: null };
    expect(verdictReadingOf(judge)).toMatchObject({ asksJudge: false });
  });
});
