/**
 * Naming asks what langevals asks: prompts copied from topic_naming.py's rendered strings.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import { describe, expect, it } from "vitest";

import {
  closestNamedPair,
  namingSplitsOf,
  namingSystemPrompt,
  pairSystemPrompt,
  seededRandom,
  TOPIC_NAMES_TOOL_DESCRIPTION,
  topicSamplesOf,
} from "../topic-naming.rules.ts";
import prompts from "./fixtures/langevals-naming-prompts.json" with { type: "json" };

describe("topic naming prompts", () => {
  it("renders langevals' naming prompt byte for byte, without and with existing names", () => {
    expect(namingSystemPrompt({ existing: [] })).toBe(
      prompts.names.replace("{EXISTING_MESSAGE}", ""),
    );
    expect(namingSystemPrompt({ existing: ["Billing", "Shipping"] })).toBe(
      prompts.names.replace(
        "{EXISTING_MESSAGE}",
        prompts.existing.replace("{EXISTING}", "Billing\nShipping"),
      ),
    );
  });

  it("renders the pair prompt and the tool description byte for byte", () => {
    expect(pairSystemPrompt()).toBe(prompts.pair);
    expect(TOPIC_NAMES_TOOL_DESCRIPTION).toBe(prompts.tool);
  });
});

describe("topic naming samples and splits", () => {
  it("takes at most 5 distinct texts per subtopic, cut to 140 characters, 30 per topic", () => {
    const long = "x".repeat(200);
    const samples = topicSamplesOf({
      subtopicTexts: Array.from({ length: 8 }, (_, sub) =>
        Array.from({ length: 9 }, (_, item) => `${sub}-${item % 7}-${long}`),
      ),
      random: seededRandom("seed"),
    });
    expect(samples).toHaveLength(30);
    expect(new Set(samples).size).toBe(30);
    expect(samples.every((sample) => sample.length === 140)).toBe(true);
  });

  it("draws the same samples for the same seed", () => {
    const texts = [Array.from({ length: 20 }, (_, index) => `text ${index}`)];
    expect(topicSamplesOf({ subtopicTexts: texts, random: seededRandom("a") })).toEqual(
      topicSamplesOf({ subtopicTexts: texts, random: seededRandom("a") }),
    );
  });

  /** @scenario "A first window finds topics, names them and keeps them for the evaluation" */
  it("closes a naming split once it holds its share of at most 150 samples", () => {
    const thirty = Array.from({ length: 30 }, () => "s");
    expect(namingSplitsOf(Array.from({ length: 4 }, () => thirty))).toEqual([[0, 1, 2, 3]]);
    expect(namingSplitsOf(Array.from({ length: 7 }, () => thirty))).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6],
    ]);
    const samples = (count: number) => Array.from({ length: count }, () => "s");
    const uneven = [25, 30, 30, 30, 30, 30, 30, 30, 30, 30, 5].map(samples);
    const splits = namingSplitsOf(uneven);
    expect(splits.flat()).toEqual(uneven.map((_, index) => index));
    const sizes = splits.map((split) =>
      split.reduce((sum, index) => sum + uneven[index]!.length, 0),
    );
    expect(Math.max(...sizes)).toBeLessThanOrEqual(150);
  });

  /** @scenario "Similar names are told apart at most three times" */
  it("picks the closest pair of names only when 0.6 or less apart", () => {
    const near = closestNamedPair({
      names: ["Billing", "Billing issues", "Shipping"],
      embeddings: [
        [1, 0, 0],
        [0.9, 0.1, 0],
        [0, 0, 1],
      ],
    });
    expect(near).toMatchObject({ kind: "similar", a: 0, b: 1 });
    expect(
      closestNamedPair({
        names: ["Billing", null, "Shipping"],
        embeddings: [
          [1, 0, 0],
          [1, 0, 0],
          [0, 0, 1],
        ],
      }),
    ).toEqual({ kind: "none" });
  });
});
