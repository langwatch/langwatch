/**
 * The bound a caller outside this module holds a classifier send at is never below what the
 * classifier is really sent. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */
import {
  instantEvalFittedTextMaxBytes,
  instantEvalTextBudget,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { yesNo } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { prepareInstantEvalText } from "../instant-eval-classifier-text.rules.ts";

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

describe("the most bytes a fitted text carries", () => {
  /** @scenario "A fallback page holds a long text at the size the classifier cuts it to" */
  it.each([
    ["a short text", "hello"],
    ["a long transcript", "the user said no. ".repeat(20_000)],
    ["a long JSON digest", '{"a":[1,2],"b":"c"},'.repeat(20_000)],
    ["a long mix of both", 'the user said {"a":1} and then left '.repeat(10_000)],
    ["a long multi-byte text", "\u4f60\u597d\ud83d\ude42".repeat(30_000)],
  ])("is at least what is sent for %s, for few and many questions", (_, text) => {
    for (const count of [1, 20]) {
      const questions = Array.from({ length: count }, (__, at) => yesNo(`q${at}`, "is it polite"));
      const budgetTokens = instantEvalTextBudget({ questions });

      const sent = bytesOf(prepareInstantEvalText({ text, budgetTokens }).text);

      const bound = instantEvalFittedTextMaxBytes({ text, questions });
      expect(bound).toBeGreaterThanOrEqual(sent);
      expect(bound).toBeLessThanOrEqual(bytesOf(text));
    }
  });
});
