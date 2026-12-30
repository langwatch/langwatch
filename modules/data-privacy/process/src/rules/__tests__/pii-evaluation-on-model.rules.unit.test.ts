/**
 * Which of the model's answers an evaluator check can read.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { isPiiModelFindings } from "../pii-evaluation-on-model.rules.ts";

describe("isPiiModelFindings", () => {
  /** @scenario "A long text whose offsets cannot be trusted has findings and no masked text" */
  it("reads a finding that starts before the text, so it is placed and not lost", () => {
    const finding = { entity_type: "EMAIL_ADDRESS", score: 1, start: -1, end: 14 };

    expect(isPiiModelFindings([finding])).toBe(true);
  });

  /** @scenario "A piece answered without a list of findings fails the whole check" */
  it.each([undefined, null, {}, [{ score: 1, start: 0, end: 5 }]])("refuses %j", (raw) => {
    expect(isPiiModelFindings(raw)).toBe(false);
  });
});
