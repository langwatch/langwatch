/**
 * A release that writes the queued and dropped turn statuses (ADR-232 decision 9) must have
 * readers that take them back: the turn store validates every status it writes and reads.
 * @vitest-environment node
 * @see modules/langy/specs/langy-post-as-member.feature
 */
import { createTenantId } from "@langwatch/eventing";
import {
  initLangyConversationTurnState,
  LANGY_CONVERSATION_TURN_STATUS,
  makeConversationTurnKey,
} from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { LangyMemoryStore } from "../memory/langy-memory.store.ts";
import { MemoryLangyConversationTurnProjectionRepository } from "../memory/memory.langy-conversation-turn-projection.repository.ts";

const CONTEXT = {
  tenantId: createTenantId("project-1"),
  aggregateId: "conversation-1",
  key: makeConversationTurnKey("conversation-1", "turn-queued"),
};

describe("the turn store", () => {
  describe.each([LANGY_CONVERSATION_TURN_STATUS.QUEUED, LANGY_CONVERSATION_TURN_STATUS.DROPPED])(
    "given a turn whose status is %s",
    (status) => {
      /** @scenario "A reader accepts the queued and dropped statuses" */
      it("stores it and reads it back", async () => {
        const store = MemoryLangyConversationTurnProjectionRepository.create(
          LangyMemoryStore.create(),
        );
        await store.store(
          {
            state: {
              ...initLangyConversationTurnState(),
              Status: status,
              CreatedAt: 1,
              UpdatedAt: 1,
              LastEventOccurredAt: 1,
            },
            cursor: { acceptedAt: 1, eventId: "evt-1" },
            occurredAt: 1,
            createdAt: 1,
            updatedAt: 1,
            version: "2026-12-18",
          },
          CONTEXT,
        );

        const read = await store.get(CONTEXT.key, CONTEXT);

        expect(read).toMatchObject({ kind: "folded", projection: { state: { Status: status } } });
      });
    },
  );
});
