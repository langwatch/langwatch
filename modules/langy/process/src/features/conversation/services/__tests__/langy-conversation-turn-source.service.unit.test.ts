/**
 * A server-side handler of a team turn reads the turn's source off its fold (ADR-232 d15).
 * @see modules/langy/specs/langy-unattended-turn.feature
 */
import { createTenantId } from "@langwatch/eventing";
import {
  foldLangyConversationTurn,
  initLangyConversationTurnState,
  LANGY_CONVERSATION_EVENT_TYPES,
  type LangyTeamRunData,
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
const SOURCE = { kind: "insight_schedule", ref: { scheduleId: "schedule-1" } };

async function serviceWithTurn({ teamRun }: { teamRun?: LangyTeamRunData }) {
  const memory = LangyMemoryStore.create();
  const turnStates = MemoryLangyConversationTurnProjectionRepository.create(memory);
  const state = foldLangyConversationTurn(initLangyConversationTurnState(), {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    occurredAt: 1,
    data: { conversationId: CONVERSATION_ID, turnId: "turn-1", ...(teamRun ? { teamRun } : {}) },
  });
  await turnStates.store(
    {
      state: { ...state, CreatedAt: 1, UpdatedAt: 1, LastEventOccurredAt: 1 },
      cursor: { acceptedAt: 1, eventId: "evt-1" },
      occurredAt: 1,
      createdAt: 1,
      updatedAt: 1,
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

describe("findTurnSource", () => {
  describe("given a team turn accepted with a source", () => {
    /** @scenario "A tool handler reads a team turn's source while the turn runs" */
    it("answers the source while the turn runs", async () => {
      const service = await serviceWithTurn({
        teamRun: { idempotencyKey: "insight-daily-run:schedule-1:run-1", source: SOURCE },
      });

      await expect(
        service.findTurnSource({
          projectId: PROJECT_ID,
          conversationId: CONVERSATION_ID,
          turnId: "turn-1",
        }),
      ).resolves.toEqual([SOURCE]);
    });
  });

  describe("given a turn started without a source", () => {
    /** @scenario "A tool handler reads a team turn's source while the turn runs" */
    it("answers none for a team turn with no source, a person's turn, or an unknown turn", async () => {
      const teamWithout = await serviceWithTurn({
        teamRun: { idempotencyKey: "insight-daily-run:schedule-1:run-1" },
      });
      const person = await serviceWithTurn({});
      const ids = { projectId: PROJECT_ID, conversationId: CONVERSATION_ID };

      await expect(teamWithout.findTurnSource({ ...ids, turnId: "turn-1" })).resolves.toEqual([]);
      await expect(person.findTurnSource({ ...ids, turnId: "turn-1" })).resolves.toEqual([]);
      await expect(person.findTurnSource({ ...ids, turnId: "turn-2" })).resolves.toEqual([]);
    });
  });
});
