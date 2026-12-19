/**
 * A module reads what a Langy turn's model calls cost off the turn's fold (ADR-232 d20).
 * @see modules/langy/specs/langy-turn-cost.feature
 */
import { createTenantId } from "@langwatch/eventing";
import {
  foldLangyConversationTurn,
  initLangyConversationTurnState,
  LANGY_CONVERSATION_EVENT_TYPES,
  type LangyConversationTurnEvent,
  makeConversationTurnKey,
} from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import { LangyMemoryStore } from "../../../../repositories/memory/langy-memory.store.ts";
import { MemoryLangyConversationTurnProjectionRepository } from "../../../../repositories/memory/memory.langy-conversation-turn-projection.repository.ts";
import { MemoryLangyConversationRepository } from "../../../../repositories/memory/memory.langy-conversation.repository.ts";
import { LangyConversationService } from "../langy-conversation.service.ts";

const PROJECT_ID = "project-1";
const CONVERSATION_ID = "conversation-1";
const IDS = { conversationId: CONVERSATION_ID, turnId: "turn-1" };

function priced(gatewayRequestId: string, costNanoUsd: number): LangyConversationTurnEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.TURN_COST_RECORDED,
    occurredAt: 2,
    data: { ...IDS, gatewayRequestId, costNanoUsd, costUsd: costNanoUsd / 1e9 },
  };
}

async function serviceWithTurn({ calls }: { calls: LangyConversationTurnEvent[] }) {
  const memory = LangyMemoryStore.create();
  const turnStates = MemoryLangyConversationTurnProjectionRepository.create(memory);
  const events: LangyConversationTurnEvent[] = [
    { type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED, occurredAt: 1, data: IDS },
    ...calls,
  ];
  const state = events.reduce(foldLangyConversationTurn, initLangyConversationTurnState());
  await turnStates.store(
    {
      state: { ...state, CreatedAt: 1, UpdatedAt: 2, LastEventOccurredAt: 2 },
      cursor: { acceptedAt: 2, eventId: "evt-2" },
      occurredAt: 2,
      createdAt: 1,
      updatedAt: 2,
      version: "2026-12-19",
    },
    {
      tenantId: createTenantId(PROJECT_ID),
      aggregateId: CONVERSATION_ID,
      key: makeConversationTurnKey(CONVERSATION_ID, "turn-1"),
    },
  );
  return LangyConversationService.create({
    commands: createApiFixture<LangyConversationCommands>({}),
    repository: MemoryLangyConversationRepository.create(memory),
    turnStates,
  });
}

describe("findTurnCost", () => {
  const ids = { projectId: PROJECT_ID, conversationId: CONVERSATION_ID };

  describe("given a turn with two priced calls", () => {
    /** @scenario "A module reads what a turn cost so far" */
    it("answers the summed cost and the call count", async () => {
      const service = await serviceWithTurn({
        calls: [priced("req-1", 1_000_000), priced("req-2", 2_500_000)],
      });

      await expect(service.findTurnCost({ ...ids, turnId: "turn-1" })).resolves.toEqual([
        { costUsd: 0.0035, callCount: 2 },
      ]);
    });
  });

  describe("given a turn with no priced call", () => {
    /** @scenario "A module reads what a turn cost so far" */
    it("answers no entry, as for an unknown turn", async () => {
      const service = await serviceWithTurn({ calls: [] });

      await expect(service.findTurnCost({ ...ids, turnId: "turn-1" })).resolves.toEqual([]);
      await expect(service.findTurnCost({ ...ids, turnId: "turn-2" })).resolves.toEqual([]);
    });
  });
});
