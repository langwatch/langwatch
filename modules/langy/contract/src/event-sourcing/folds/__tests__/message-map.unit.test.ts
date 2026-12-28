/**
 * The message map keeps who sent a person's message, so a team conversation can name its author.
 * @see specs/langy/team-conversation.feature
 */
import { describe, expect, it } from "vitest";

import { LANGY_CONVERSATION_EVENT_TYPES } from "../../../constants.ts";
import { type LangyMessageEvent, mapLangyMessageEvent } from "../message-map.ts";

const AT = { id: "event-1", createdAt: 2_000, occurredAt: 1_000 };
const PARTS = [{ type: "text" as const, text: "Why did the trace fail?" }];

function recorded(userId: string): LangyMessageEvent {
  return {
    ...AT,
    type: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED,
    data: { conversationId: "conv-1", userId, messageId: "m1", role: "user", parts: PARTS },
  };
}

describe("mapLangyMessageEvent", () => {
  describe("when a person's message is recorded", () => {
    it("keeps the sender as the row's author", () => {
      expect(mapLangyMessageEvent(recorded("user-2"))).toMatchObject({
        MessageId: "m1",
        Role: "user",
        UserId: "user-2",
      });
    });

    it("keeps no author for an empty sender id", () => {
      expect(mapLangyMessageEvent(recorded("")).UserId).toBeNull();
    });
  });

  describe("when Langy answers", () => {
    it("keeps no author", () => {
      const answered: LangyMessageEvent = {
        ...AT,
        type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
        data: {
          conversationId: "conv-1",
          turnId: "turn-1",
          messageId: "m2",
          role: "assistant",
          parts: PARTS,
          outcome: "completed",
        },
      };

      expect(mapLangyMessageEvent(answered).UserId).toBeNull();
    });
  });

  describe("when a message is imported into a fork", () => {
    it("keeps no author, since the import names none", () => {
      const imported: LangyMessageEvent = {
        ...AT,
        type: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_IMPORTED,
        data: {
          conversationId: "conv-fork",
          sourceConversationId: "conv-1",
          sourceMessageId: "m1",
          messageId: "m3",
          role: "user",
          parts: PARTS,
        },
      };

      expect(mapLangyMessageEvent(imported).UserId).toBeNull();
    });
  });
});
