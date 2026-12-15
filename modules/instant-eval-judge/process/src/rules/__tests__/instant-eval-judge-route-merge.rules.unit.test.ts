/**
 * The tokens a routed job merged from several parts reports: pure rules over made-up parts.
 * No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { describe, expect, it } from "vitest";

import { choiceOf, rating } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { instantEvalMergedJudgementOf } from "../instant-eval-judge-route-merge.rules.ts";

const POLITE = rating("polite", "how polite, 1 to 5");
const TOPIC = choiceOf("topic", "which topic", ["billing", "shipping", "other"]);

const part = (kind: "category" | "score", questionId: string, outputTokens?: number) => ({
  kind,
  judgement: {
    verdicts: [kind === "score" ? { questionId, score: 3 } : { questionId, label: "other" }],
    inputTokens: 10,
    ...(outputTokens === undefined ? {} : { outputTokens }),
    isTextTruncated: false,
    costNanoUsd: 5,
  },
});

describe("given a routed job merged from several parts", () => {
  /** @scenario "A routed job merged from several parts carries the sum of their output tokens" */
  it("sums the output tokens of every part that reported them", () => {
    const merged = instantEvalMergedJudgementOf({
      questions: [POLITE, TOPIC],
      parts: [part("category", "topic", 4), part("score", "polite", 3)],
    });

    expect(merged.inputTokens).toBe(20);
    expect(merged.outputTokens).toBe(7);
  });

  it("counts a part that reported none as zero beside one that did", () => {
    const merged = instantEvalMergedJudgementOf({
      questions: [POLITE, TOPIC],
      parts: [part("category", "topic"), part("score", "polite", 3)],
    });

    expect(merged.outputTokens).toBe(3);
  });

  it("leaves output tokens out when no part reported them", () => {
    const merged = instantEvalMergedJudgementOf({
      questions: [POLITE, TOPIC],
      parts: [part("category", "topic"), part("score", "polite")],
    });

    expect(merged).not.toHaveProperty("outputTokens");
  });
});
