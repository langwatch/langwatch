/**
 * The conversation starts its oldest queued post as its author, asking membership again; an
 * author who may no longer write drops the post so the next one can start.
 * @vitest-environment node
 * @see modules/langy/specs/langy-post-as-member.feature
 */
import {
  initLangyConversationTurnState,
  type LangyConversationTurnData,
  type LangyStartConversationTurnInput,
} from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { LangyMemoryStore } from "../../../../repositories/memory/langy-memory.store.ts";
import { MemoryLangyTurnAdmissionRepository } from "../../../../repositories/memory/memory.langy-turn-admission.repository.ts";
import type { LangyConversationOwnership } from "../../../../rules/langy-conversation-scope.rules.ts";
import {
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
} from "../../../../services/langy-team-read-gate.service.ts";
import { LangyQueuedTurnStartService } from "../langy-queued-turn-start.service.ts";
import { LangyTurnSharedService } from "../langy-turn-shared.service.ts";

const PROJECT_ID = "project-1";
const CONVERSATION_ID = "conversation-team";
const AUTHOR_ID = "user-author";
const KEY = "insight-fix:insight-1:user-author";
const TEXT = "Fix the broken graph";
const SHARED = LangyTurnSharedService.create();
const TURN_ID = SHARED.langyTurnIdentity({
  userId: AUTHOR_ID,
  idempotencyKey: KEY,
  messages: SHARED.memberPostMessages(TEXT),
}).turnId;
const QUEUED = {
  projectId: PROJECT_ID,
  conversationId: CONVERSATION_ID,
  turnId: TURN_ID,
  userId: AUTHOR_ID,
};

type Started = LangyStartConversationTurnInput & {
  queueWhenBusy?: boolean;
  isOldestQueued?: boolean;
};

async function harness({
  deactivated = false,
  ownership = "other_team",
  teamAnswer = LANGY_TEAM_READ.MEMBER,
  stillBusy = false,
}: {
  deactivated?: boolean;
  ownership?: LangyConversationOwnership;
  teamAnswer?: LangyTeamReadAnswer;
  stillBusy?: boolean;
} = {}) {
  const admission = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
  await admission.claim({
    projectId: PROJECT_ID,
    userId: "user-other",
    idempotencyKey: "other-send",
    conversationId: CONVERSATION_ID,
    turnId: "turn-running",
  });
  await admission.claim({
    projectId: PROJECT_ID,
    userId: AUTHOR_ID,
    idempotencyKey: KEY,
    conversationId: CONVERSATION_ID,
    turnId: TURN_ID,
    queueWhenBusy: true,
  });
  const starts: Started[] = [];
  const drops: { reason: string; turnId: string }[] = [];
  const turn: LangyConversationTurnData = {
    ...initLangyConversationTurnState(),
    ConversationId: CONVERSATION_ID,
    TurnId: TURN_ID,
    Status: "queued",
    // Stored as JSONB, which may reorder a part's keys: the start rebuilds the message from text.
    QuestionParts: [{ text: TEXT, type: "text" }],
    CreatedAt: 0,
    UpdatedAt: 0,
    LastEventOccurredAt: 0,
  };
  const service = LangyQueuedTurnStartService.create({
    langy: {
      findOwnership: async () => ownership,
      findTurn: async () => [turn],
      startMemberPost: async (input) => {
        starts.push(input);
        return stillBusy
          ? { conversationId: CONVERSATION_ID, turnId: TURN_ID, queued: true }
          : { conversationId: CONVERSATION_ID, turnId: TURN_ID };
      },
      dropQueuedMessage: async ({ reason, turnId }) => void drops.push({ reason, turnId }),
    },
    admission,
    users: {
      findById: async ({ id }) => ({
        id,
        name: "Avery",
        email: "avery@example.test",
        emailVerified: true,
        image: null,
        pendingSsoSetup: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        lastLoginAt: null,
        deactivatedAt: deactivated ? new Date(0) : null,
      }),
    },
    teamGate: { ask: async () => teamAnswer },
  });
  return { service, starts, drops, admission };
}

describe("LangyQueuedTurnStartService", () => {
  describe("given the oldest queued post, by a member still on the team", () => {
    /** @scenario "Queued posts start one at a time, oldest first, each as its own author" */
    it("starts it as its author, under the key and words it was posted with", async () => {
      const { service, starts, drops } = await harness();

      await service.startQueuedTurn(QUEUED);

      expect(drops).toEqual([]);
      expect(starts).toMatchObject([
        {
          projectId: PROJECT_ID,
          idempotencyKey: KEY,
          requestedConversationId: CONVERSATION_ID,
          session: { user: { id: AUTHOR_ID } },
          isOldestQueued: true,
          queueWhenBusy: true,
        },
      ]);
      const restarted = SHARED.langyTurnIdentity({
        userId: AUTHOR_ID,
        idempotencyKey: starts[0]!.idempotencyKey,
        messages: starts[0]!.messages,
      });
      expect(restarted.turnId).toBe(TURN_ID);
    });
  });

  describe("given an author who has left the team since posting", () => {
    /** @scenario "A queued post whose author has left is dropped and the next one starts" */
    it("drops the post and starts no turn for it", async () => {
      const { service, starts, drops, admission } = await harness({
        teamAnswer: LANGY_TEAM_READ.NOT_MEMBER,
      });

      await service.startQueuedTurn(QUEUED);

      expect(starts).toEqual([]);
      expect(drops).toEqual([{ reason: "author_left", turnId: TURN_ID }]);
      await expect(admission.findQueuedRequests(QUEUED)).resolves.toEqual([]);
    });
  });

  describe("given an author whose account was deactivated", () => {
    it("drops the post", async () => {
      const { service, starts, drops } = await harness({ deactivated: true });

      await service.startQueuedTurn(QUEUED);

      expect(starts).toEqual([]);
      expect(drops).toEqual([{ reason: "author_left", turnId: TURN_ID }]);
    });
  });

  describe("given a conversation archived after the post", () => {
    it("drops the post as the conversation closed", async () => {
      const { service, drops } = await harness({ ownership: "archived" });

      await service.startQueuedTurn(QUEUED);

      expect(drops).toEqual([{ reason: "conversation_closed", turnId: TURN_ID }]);
    });
  });

  describe("given the conversation is still held when the start is asked", () => {
    it("fails, so the start is retried and the post stays queued", async () => {
      const { service, admission } = await harness({ stillBusy: true });

      await expect(service.startQueuedTurn(QUEUED)).rejects.toThrow(/still busy/);
      await expect(admission.findQueuedRequests(QUEUED)).resolves.toHaveLength(1);
    });
  });

  describe("given a post a replay already started", () => {
    it("does nothing", async () => {
      const { service, starts, drops, admission } = await harness();
      await admission.dropQueuedRequest(QUEUED);

      await service.startQueuedTurn(QUEUED);

      expect(starts).toEqual([]);
      expect(drops).toEqual([]);
    });
  });
});
