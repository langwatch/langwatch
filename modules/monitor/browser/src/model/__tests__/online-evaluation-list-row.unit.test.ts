/**
 * How one row of the online evaluations list reads a topic clustering week and a model's name.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import { describe, expect, it } from "vitest";

import { labelStripOf, modelNameOf, topicsResultOf } from "../online-evaluation-list-row.ts";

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

describe("modelNameOf", () => {
  it("names a LangWatch model by its product name and others without the provider", () => {
    expect(modelNameOf("langwatch/instant-evals")).toBe("LangWatch Instant (preview)");
    expect(modelNameOf("openai/gpt-6-luna")).toBe("gpt-6-luna");
  });
});
