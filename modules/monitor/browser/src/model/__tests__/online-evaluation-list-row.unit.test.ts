/**
 * How one row of the online evaluations list reads a topic clustering week and a model's name.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import { PII_CHECK_REFUSAL_TEXTS } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  labelStripOf,
  modelNameOf,
  topicsResultOf,
  trendOf,
  trendPointsOf,
} from "../online-evaluation-list-row.ts";
import { resultWords } from "../online-evaluation-results-words.ts";
import { reasonTextOf, skipDetailOf, skipReasonWordsOf } from "../online-evaluation-skip-words.ts";

describe("skipReasonWordsOf", () => {
  it("reads a stored skip code in plain words, and leaves other texts alone", () => {
    const stored = "Instant Evals skipped this evaluation: nothing_to_judge";
    expect(skipReasonWordsOf(stored)).toBe("nothing to judge");
    expect(reasonTextOf(stored)).toBe("Nothing to judge");
    expect(reasonTextOf("The trace had no output to judge.")).toBe(
      "The trace had no output to judge.",
    );
  });

  /** @scenario A skip reads by the code it was stored with, whatever its text says */
  it("reads the stored code first, and the text when the code has no words", () => {
    const coded = { skipCode: "nothing_to_judge" };
    expect(skipDetailOf("There was nothing in it.", coded)).toBe("nothing to judge");
    expect(reasonTextOf("There was nothing in it.", coded)).toBe("Nothing to judge");

    const missing = { skipCode: "evaluator_missing_field" };
    const sentence = "This trace has no expected output, so the evaluator skipped it";
    expect(skipDetailOf(sentence, missing)).toBe("no expected output");
    expect(reasonTextOf(sentence, missing)).toBe(sentence);
  });

  /** @scenario A PII check skipped at the monthly maximum says so */
  it("says the monthly maximum is reached", () => {
    const coded = { skipCode: "pii_monthly_maximum_reached" };
    expect(reasonTextOf("Skipped.", coded)).toBe("The monthly maximum for PII checks is reached");
  });

  /** @scenario A PII check skipped with no PII model says so */
  it("says the PII model is not set up", () => {
    const coded = { skipCode: "pii_model_not_configured" };
    expect(reasonTextOf("Skipped.", coded)).toBe("The PII model is not set up on this server");
  });

  /** @scenario A PII check skipped without the plan says so in short */
  it("says in short what the plan lacks", () => {
    const detail = (skipCode: string) =>
      skipDetailOf("A long text. Upgrade the plan.", { skipCode });
    expect(detail("pii_model_plan_required")).toBe("your plan doesn't include PII detection");
    expect(detail("pii_not_chargeable")).toBe("your plan can't be charged for PII checks yet");
  });

  /** @scenario "A PII check skipped for its price names no settings path" */
  it("says who accepts the price, without the path the stored text holds", () => {
    const stored = PII_CHECK_REFUSAL_TEXTS.price_not_accepted;
    expect(stored).toContain("/settings/");
    expect(reasonTextOf(stored, { skipCode: "pii_price_not_accepted" })).toBe(
      "An organization admin has to accept the price of PII checks",
    );
  });

  /** @scenario A skip code we do not know reads as it was stored */
  it.each(["constructor", "__proto__", "not_a_known_code"])(
    "leaves the unknown code %s as it was stored",
    (code) => {
      const stored = `Instant Evals skipped this evaluation: ${code}`;
      expect(skipReasonWordsOf(stored)).toBeNull();
      expect(reasonTextOf(stored)).toBe(stored);
    },
  );
});

const topic = (label: string, share: number, grouped = false) => ({
  label,
  count: Math.round(share * 100),
  share,
  grouped,
});

describe("topicsResultOf", () => {
  /** @scenario Topics past the ones named still count as more topics */
  it("reads a grouped tail as more topics and names the largest", () => {
    const result = topicsResultOf([
      topic("Billing", 0.4),
      topic("Shipping", 0.2),
      topic("Returns", 0.15),
      topic("Login", 0.1),
      topic("Refunds", 0.05),
      topic("Other topics", 0.1, true),
    ]);
    expect(result?.text).toBe("Over 5 topics, largest Billing (40%)");
    expect(result?.bar).toHaveLength(6);
    expect(result?.bar.at(-1)?.color).toBe("gray.emphasized");
  });

  /** @scenario What fits no topic is not counted as a topic */
  it("leaves Other out of the count and the largest, but keeps its part of the bar", () => {
    const result = topicsResultOf([topic("Other", 0.6), topic("Billing", 0.4)]);
    expect(result?.text).toBe("1 topic, largest Billing (40%)");
    expect(result?.bar).toHaveLength(2);
    expect(topicsResultOf([topic("Other", 1)])?.text).toBe("0 topics, largest Other (100%)");
  });

  it("names one topic in the singular", () => {
    expect(topicsResultOf([topic("Billing", 1)])?.text).toBe("1 topic, largest Billing (100%)");
  });

  it("reads nothing without a named topic", () => {
    expect(topicsResultOf([])).toBeNull();
  });
});

describe("labelStripOf", () => {
  it("gives neighbouring labels different colours", () => {
    const strip = labelStripOf([topic("a", 0.5), topic("b", 0.3), topic("c", 0.2)]);
    expect(new Set(strip.map((part) => part.color)).size).toBe(3);
  });
});

describe("resultWords", () => {
  it("reads its two lines as one, and keeps a comma that is in a line", () => {
    expect(resultWords({ headline: "94% pass", detail: "841 of 14,020 failed" })).toEqual({
      text: "94% pass, 841 of 14,020 failed",
      headline: "94% pass",
      detail: "841 of 14,020 failed",
    });
    expect(resultWords({ headline: "late, but refunded 79%" })).toEqual({
      text: "late, but refunded 79%",
      headline: "late, but refunded 79%",
      detail: null,
    });
  });
});

describe("trendPointsOf and trendOf", () => {
  it("draws the days that have a pass rate, and reads the week as going up", () => {
    const day = (passRate: number | null) => ({ passRate, meanScore: null });
    const points = trendPointsOf({ metric: "pass_rate", days: [day(0.8), day(null), day(0.9)] });
    expect(points).toEqual([0.8, 0.9]);
    expect(trendOf(points)).toBe("up");
    expect(trendOf([])).toBe("neutral");
  });
});

describe("modelNameOf", () => {
  it("names a LangWatch model by its product name and others without the provider", () => {
    expect(modelNameOf("langwatch/instant-evals")).toBe("LangWatch Instant (preview)");
    expect(modelNameOf("openai/gpt-6-luna")).toBe("gpt-6-luna");
    expect(modelNameOf("openai/decisions:gpt-6-luna")).not.toBe("Model no longer offered");
  });

  it.each([
    "typesafe/decisions:jev-1.14.0",
    "openrouter/decisions:typesafe/jev-1.14",
    "acme/decisions:not-in-the-catalogue",
  ])("names %s as no longer offered", (id) => {
    expect(modelNameOf(id)).toBe("Model no longer offered");
  });
});
