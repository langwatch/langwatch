/** @see modules/evaluation/specs/online-evaluation-topic-clustering.feature */
import {
  buildParsedTurns,
  type ConversationTurnSource,
  renderConversationMarkdown,
} from "@langwatch/trace-contract/conversation";
import { describe, expect, it } from "vitest";

import { topicTextOf } from "../evaluation-batch.rules.ts";

const turn = ({ index, user }: { index: number; user: string }): ConversationTurnSource => ({
  traceId: `trace-${index}`,
  timestamp: Date.parse("2026-12-18T10:00:00.000Z") + index * 60_000,
  durationMs: 1_200,
  models: ["gpt-5-mini"],
  totalCost: 0.01,
  totalTokens: 100,
  input: JSON.stringify([
    { role: "system", content: "You are the support agent of a shop." },
    { role: "user", content: user },
  ]),
  output: `Answer ${index}`,
});

describe("the text a conversation is grouped by", () => {
  /** @scenario "A conversation is grouped by what was said in it" */
  it("starts with the first message and leaves out the headings", () => {
    const { text } = renderConversationMarkdown({
      conversationId: "thread-1",
      turns: buildParsedTurns({
        turns: [
          turn({ index: 0, user: "Where is my refund?" }),
          turn({ index: 1, user: "It was order 12." }),
        ],
      }),
    });
    expect(text).toContain("# Conversation `thread-1`");
    expect(text).toContain("support agent of a shop");

    expect(topicTextOf({ text })).toBe(
      [
        "**User:**\n\nWhere is my refund?",
        "**Assistant:**\n\nAnswer 0",
        "**User:**\n\nIt was order 12.",
        "**Assistant:**\n\nAnswer 1",
      ].join("\n\n"),
    );
  });

  it("leaves other text as it is", () => {
    const text = "## Turn 1 of the wheel\n\n# Conversation starters";

    expect(topicTextOf({ text, more: "second" })).toBe(`${text}\nsecond`);
  });
});
