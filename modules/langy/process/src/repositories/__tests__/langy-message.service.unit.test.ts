import { LangyConversationNotFoundError } from "@langwatch/langy-contract";
import { describe, expect, it, vi } from "vitest";

import {
  LangyMessageService,
  type LangyReadableConversations,
} from "../../services/langy-message.service.ts";
import type { LangyMessageRepository } from "../langy-message.repository.ts";

function makeMessageRepo(overrides?: Partial<LangyMessageRepository>) {
  return {
    findAllByConversation: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as LangyMessageRepository;
}

describe("LangyMessageService", () => {
  describe("when the reader may open the conversation", () => {
    it("returns messages after checking project, user, and conversation scope", async () => {
      const rows = [
        {
          id: "message-1",
          role: "user" as const,
          parts: [{ type: "text" as const, text: "hello" }],
          createdAt: new Date(),
        },
      ];
      const findAllByConversation = vi.fn().mockResolvedValue(rows);
      const messages = makeMessageRepo({ findAllByConversation });
      const assertReadable = vi.fn<LangyReadableConversations["assertReadable"]>();
      assertReadable.mockResolvedValue(undefined);
      const service = LangyMessageService.create(messages, { assertReadable });

      await expect(
        service.getAllByConversation({
          conversationId: "conversation-1",
          projectId: "project-1",
          userId: "user-1",
        }),
      ).resolves.toEqual(rows);

      expect(assertReadable).toHaveBeenCalledWith({
        id: "conversation-1",
        projectId: "project-1",
        userId: "user-1",
      });
      expect(findAllByConversation).toHaveBeenCalledWith({
        conversationId: "conversation-1",
        projectId: "project-1",
      });
    });
  });

  describe.each([
    "private conversation owned by another user",
    "missing conversation",
    "team conversation closed to a former member",
  ])("when the target is a %s", () => {
    it("reports the same not-found result without reading its messages", async () => {
      const findAllByConversation = vi.fn().mockResolvedValue([]);
      const messages = makeMessageRepo({ findAllByConversation });
      const service = LangyMessageService.create(messages, {
        // The conversation reads deliberately collapse private, absent and closed.
        assertReadable: async () => {
          throw new LangyConversationNotFoundError("conversation-1");
        },
      });

      await expect(
        service.getAllByConversation({
          conversationId: "conversation-1",
          projectId: "project-1",
          userId: "user-1",
        }),
      ).rejects.toMatchObject({
        code: "langy_conversation_not_found",
        meta: { conversationId: "conversation-1" },
      });
      expect(findAllByConversation).not.toHaveBeenCalled();
    });
  });
});

describe("createLangyTrustedMessageReader", () => {
  it("flattens stored rows for title generation without exposing the capability on the user service", async () => {
    const repo = makeMessageRepo({
      findAllByConversation: vi.fn().mockResolvedValue([
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
          createdAt: new Date(),
        },
        {
          id: "m2",
          role: "assistant",
          parts: [
            { type: "text", text: "line one" },
            { type: "text", text: "line two" },
          ],
          createdAt: new Date(),
        },
      ]),
    });
    const trustedReader = LangyMessageService.createTrustedMessageReader(repo);

    await expect(
      trustedReader.getRecordsByConversation({
        conversationId: "c1",
        projectId: "p1",
      }),
    ).resolves.toEqual([
      { id: "m1", role: "user", content: "hello" },
      { id: "m2", role: "assistant", content: "line one\nline two" },
    ]);
  });

  it("yields empty content for non-text parts", async () => {
    const repo = makeMessageRepo({
      findAllByConversation: vi.fn().mockResolvedValue([
        {
          id: "m1",
          role: "assistant",
          parts: [{ type: "tool-call" }],
          createdAt: new Date(),
        },
      ]),
    });

    await expect(
      LangyMessageService.createTrustedMessageReader(repo).getRecordsByConversation({
        conversationId: "c1",
        projectId: "p1",
      }),
    ).resolves.toEqual([{ id: "m1", role: "assistant", content: "" }]);
  });
});
