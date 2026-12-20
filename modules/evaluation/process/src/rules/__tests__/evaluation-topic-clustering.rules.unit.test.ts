/** @see modules/evaluation/specs/online-evaluation-topic-clustering.feature */
import { describe, expect, it } from "vitest";

import { topicResultOf } from "../evaluation-topic-clustering.rules.ts";

describe("a topic clustering item's result", () => {
  /** @scenario "A topic item's result is its topic name, with the window's cost shared" */
  it("is processed with the topic as its label, no verdict, no score and its share of the cost", () => {
    const result = topicResultOf({
      topic: { kind: "topic", name: "Refund requests", costUsd: 0.001 },
      isConversation: true,
    });

    expect(result).toEqual({
      status: "processed",
      label: "Refund requests",
      cost: { amount: 0.001, currency: "USD" },
    });
  });

  /** @scenario "An unpriced window leaves its items unpriced" */
  it("carries no cost when the window could not be priced", () => {
    expect(
      topicResultOf({
        topic: { kind: "topic", name: "Refund requests", costUsd: null },
        isConversation: true,
      }),
    ).toEqual({ status: "processed", label: "Refund requests" });
  });

  /** @scenario "An item that fits no topic reads Other" */
  it("reads Other when the item fits no topic", () => {
    expect(
      topicResultOf({ topic: { kind: "topic", name: null, costUsd: 0 }, isConversation: true }),
    ).toMatchObject({ status: "processed", label: "Other" });
  });

  /** @scenario "An item with no text is skipped" */
  it("is skipped when the item has no text", () => {
    expect(topicResultOf({ topic: { kind: "no_text" }, isConversation: true })).toEqual({
      status: "skipped",
      details: "The conversation has no text to group",
    });
  });

  /** @scenario "A first window with too few items skips each item and says why" */
  it("says how many texts the first window needed and had", () => {
    expect(
      topicResultOf({
        topic: { kind: "too_few_texts", count: 6, minimum: 10 },
        isConversation: true,
      }),
    ).toEqual({
      status: "skipped",
      details: "At least 10 conversations with text are needed to find topics; this window had 6",
    });
  });

  /** @scenario "A topic clustering run outside a batch window is skipped" */
  it("is skipped when the run carries no window", () => {
    expect(topicResultOf({ topic: undefined, isConversation: false })).toEqual({
      status: "skipped",
      details: "Topic clustering runs only at batch level",
    });
  });
});
