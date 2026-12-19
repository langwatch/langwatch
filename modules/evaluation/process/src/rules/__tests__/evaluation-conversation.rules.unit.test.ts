/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import { describe, expect, it } from "vitest";

import { readsConversationsView } from "../evaluation-conversation.rules.ts";

describe("readsConversationsView", () => {
  /** @scenario "A stored conversation-level query over traces judges nothing until saved again" */
  it("reads the view named after FROM, ignoring comments and string literals", () => {
    expect(readsConversationsView("SELECT TraceId, ConversationId FROM conversations")).toBe(true);
    expect(readsConversationsView("select TraceId from `conversations` where 1")).toBe(true);
    expect(readsConversationsView("SELECT TraceId FROM traces -- FROM conversations")).toBe(false);
    expect(readsConversationsView("SELECT TraceId FROM traces /* from conversations */")).toBe(
      false,
    );
    expect(
      readsConversationsView("SELECT TraceId FROM traces WHERE TraceName = 'from conversations'"),
    ).toBe(false);
    expect(readsConversationsView("SELECT TraceId FROM conversations_archive")).toBe(false);
    expect(readsConversationsView('SELECT TraceId FROM "conversations"')).toBe(true);
    expect(
      readsConversationsView("SELECT UserId AS `user (`, TraceId FROM conversations WHERE 1"),
    ).toBe(true);
    expect(readsConversationsView('SELECT "from conversations" FROM traces')).toBe(false);
    expect(
      readsConversationsView(
        "SELECT TraceId FROM traces WHERE ConversationId IN (SELECT ConversationId FROM conversations)",
      ),
    ).toBe(false);
  });
});
