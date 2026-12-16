/**
 * Who reads a team conversation: its team, asked live; a starter who left sees it closed.
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { LangyConversationStateData } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lapsingTurnAccess } from "../../../../__tests__/support/langy-lapsing-turn-access.ts";
import {
  langyTurnDependencies,
  langyTurnDeps,
} from "../../../../__tests__/support/langy-turn-deps.ts";
import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import type { LangyConversationListCursor } from "../../../../repositories/langy-conversation-projection.repository.ts";
import type { LangyTurnAccessRepository } from "../../../../repositories/langy-live-turn.repository.ts";
import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import { toDetailDto } from "../../../../rules/langy-panel-conversation-dto.rules.ts";
import { LangyFinalPartsService } from "../../../../services/langy-final-parts.service.ts";
import { LangyMessageService } from "../../../../services/langy-message.service.ts";
import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
import { LangyTurnStopService } from "../../../turn/services/langy-turn-stop.service.ts";
import { LangyTurnService } from "../../../turn/services/langy-turn.service.ts";
import { LangyConversationService } from "../langy-conversation.service.ts";

const PROJECT_ID = "project_1";
const STARTER = "user_starter";
const TEAMMATE = "user_teammate";
const OUTSIDER = "user_outsider";
const TEAM_CONVERSATION = "conv_team";
const STARTER_PRIVATE = "conv_starter_private";
const STARTER_SHARED = "conv_starter_shared";
const NOT_FOUND = { code: "langy_conversation_not_found" };

function conversationState(
  overrides: Partial<LangyConversationStateData>,
): LangyConversationStateData {
  return {
    ConversationId: "",
    UserId: STARTER,
    Title: null,
    TitleSource: "default" as LangyConversationStateData["TitleSource"],
    Status: "idle",
    IsShared: false,
    SharedAt: null,
    SharedById: null,
    MessageCount: 0,
    LastActivityAt: null,
    CurrentTurnId: null,
    LastError: null,
    LastModel: null,
    Origin: "interactive",
    ScopeType: "llm_ops_project",
    Visibility: "private",
    PendingHandoffToken: null,
    PendingHandoffTurnId: null,
    RunToken: null,
    ArchivedAt: null,
    CiFollowUpsInARow: 0,
    CreatedAt: 1_000,
    UpdatedAt: 1_000,
    LastEventOccurredAt: 1_000,
    ...overrides,
  };
}

async function setup({
  released = true,
  membershipFails = false,
  membershipStalls = false,
  teamTurnId,
}: {
  released?: boolean;
  /** Asking membership throws, as an authz outage would. */
  membershipFails?: boolean;
  /** Asking membership never answers, as a stalled authz call would. */
  membershipStalls?: boolean;
  /** A turn Langy is answering in the team conversation. */
  teamTurnId?: string;
} = {}) {
  const repositories = MemoryLangyRepositories.create();
  const store = async (state: Partial<LangyConversationStateData> & { ConversationId: string }) =>
    repositories.conversationState.store(
      {
        state: conversationState(state),
        cursor: { acceptedAt: 1_000, eventId: `evt_${state.ConversationId}` },
        occurredAt: 1_000,
        // The row's creation time is the stored record's, as the projection table keeps it.
        createdAt: state.CreatedAt ?? 1_000,
        updatedAt: 1_000,
        version: "v1",
      },
      { tenantId: createTenantId(PROJECT_ID), aggregateId: state.ConversationId },
    );
  await store({
    ConversationId: TEAM_CONVERSATION,
    Visibility: "team",
    Title: "Release checklist",
    MessageCount: 4,
    LastActivityAt: 20,
    LastModel: "openai/gpt-5-mini",
    ...(teamTurnId ? { CurrentTurnId: teamTurnId } : {}),
  });
  await store({ ConversationId: STARTER_PRIVATE, Title: "My notes", LastActivityAt: 10 });

  /** Who holds the team key right now: an administrator edits it mid-test. */
  const team = new Set([STARTER, TEAMMATE]);
  let isReleased = released;
  const asked: string[] = [];
  const releaseAsks: string[] = [];
  const teamGate = LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => "organization_1" },
    team: {
      isTeamReleasedFor: async ({ userId, organizationId }) => {
        releaseAsks.push(`${userId}@${organizationId}`);
        return isReleased;
      },
      isTeamMember: async ({ userId }) => {
        asked.push(userId);
        if (membershipFails) throw new Error("authz is down");
        if (membershipStalls) return new Promise<boolean>(() => undefined);
        return team.has(userId);
      },
    },
  });
  const commands = {
    updateConversationMetadata: vi.fn<LangyConversationCommands["updateConversationMetadata"]>(
      async () => undefined,
    ),
    archiveConversation: vi.fn<LangyConversationCommands["archiveConversation"]>(
      async () => undefined,
    ),
    forkConversation: vi.fn<LangyConversationCommands["forkConversation"]>(async () => undefined),
    importMessage: vi.fn<LangyConversationCommands["importMessage"]>(async () => undefined),
  };
  const conversations = LangyConversationService.create({
    commands: createApiFixture<LangyConversationCommands>(commands),
    repository: repositories.conversations,
    messages: repositories.messages,
    teamGate,
  });
  const messages = LangyMessageService.create(repositories.messages, conversations);

  return {
    conversations,
    messages,
    store,
    team,
    setReleased: (next: boolean) => {
      isReleased = next;
    },
    teamGate,
    asked,
    releaseAsks,
    commands,
    updateConversationMetadata: commands.updateConversationMetadata,
  };
}

/** Every page of a person's list read with `limit: 1`: what each page showed and its cursor. */
async function pageOneByOne({
  conversations,
  userId,
}: {
  conversations: LangyConversationService;
  userId: string;
}) {
  const listed: { id: string; atMs: number; access: string }[] = [];
  const cursors: (LangyConversationListCursor | null)[] = [];
  let cursor: LangyConversationListCursor | undefined;
  do {
    const page = await conversations.getPage({
      projectId: PROJECT_ID,
      userId,
      limit: 1,
      ...(cursor ? { cursor } : {}),
    });
    listed.push(
      ...page.items.map(({ id, lastActivityAt, access }) => ({
        id,
        atMs: lastActivityAt.epochMilliseconds,
        access,
      })),
    );
    cursors.push(page.nextCursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && cursors.length < 20);
  return { listed, cursors };
}

/** A read the dispatch window retries before answering not found, run past its waits. */
async function settled<T>(read: Promise<T>): Promise<PromiseSettledResult<T>> {
  const outcome = Promise.allSettled([read]).then(([result]) => result!);
  await vi.runAllTimersAsync();
  return outcome;
}

const readBy = (userId: string, id = TEAM_CONVERSATION) => ({ id, projectId: PROJECT_ID, userId });

/**
 * A message to the team conversation sent through the turn service, with every turn step
 * watched.
 */
function sendToTeamConversation({
  conversations,
  teamGate,
  userId,
}: {
  conversations: LangyConversationService;
  teamGate: LangyTeamReadGateService;
  userId: string;
}) {
  const acceptTurn = vi.fn(async () => ({ turnId: "turn_1" }));
  const claim = vi.fn();
  const mint = vi.fn();
  const dispatch = vi.fn();
  const turns = LangyTurnService.create(
    langyTurnDeps({
      // Own members only: the fixture copies them, not a class's prototype methods.
      conversations: {
        ensureConversation: (input) => conversations.ensureConversation(input),
        acceptTurn,
      },
      teamGate: { ask: (input) => teamGate.ask(input) },
      admission: { claim },
      sessionKeys: { mint },
      worker: { dispatch },
    }),
  );
  const send = () =>
    turns.startConversationTurn({
      projectId: PROJECT_ID,
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
      session: { user: { id: userId } },
      requestedConversationId: TEAM_CONVERSATION,
      messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      isRetry: false,
      turnContext: {},
    });
  const expectNoTurnStarted = () => {
    expect(claim).not.toHaveBeenCalled();
    expect(acceptTurn).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  };
  return { send, expectNoTurnStarted };
}

/** A stop sent through the stop service, with its recorded terminal and worker cancel watched. */
function stopTurnIn({
  conversations,
  teamGate,
  userId,
  conversationId = TEAM_CONVERSATION,
  isTurnActor = false,
  accessStore = {
    isTurnActor: async () => isTurnActor,
    findTurnSender: async () => (isTurnActor ? userId : null),
  },
}: {
  conversations: LangyConversationService;
  teamGate: LangyTeamReadGateService;
  userId: string;
  conversationId?: string;
  /** Whether the caller sent the turn being stopped. */
  isTurnActor?: boolean;
  /** Who sent the turn, asked as Stop asks it; replaces `isTurnActor` when given. */
  accessStore?: Pick<LangyTurnAccessRepository, "isTurnActor" | "findTurnSender">;
}) {
  const finalizeTurn = vi.fn(async (_input: Record<string, unknown>) => ({
    messageId: "message_stopped",
  }));
  const cancel = vi.fn(async () => undefined);
  const stops = LangyTurnStopService.create(
    langyTurnDependencies({
      conversations: {
        ensureConversation: (input) => conversations.ensureConversation(input),
        findByIdVisible: (input) => conversations.findByIdVisible(input),
        finalizeTurn,
      },
      teamGate: { ask: (input) => teamGate.ask(input) },
      // Own members only: the fixture copies them, not a class's prototype methods.
      accessStore: {
        isTurnActor: (input) => accessStore.isTurnActor(input),
        findTurnSender: (input) => accessStore.findTurnSender(input),
      },
      worker: { cancel },
      finalParts: LangyFinalPartsService.create(),
    }),
  );
  const stop = () =>
    stops.stopTurn({ projectId: PROJECT_ID, conversationId, turnId: "turn_1", userId });
  const expectNoStop = () => {
    expect(finalizeTurn).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  };
  return { stop, finalizeTurn, expectNoStop };
}

describe("given a team conversation in the project", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when a team member who did not start it reads it", () => {
    /** @scenario "Picking team starts an empty team conversation" */
    it("opens it and lists it with its messages counted", async () => {
      const { conversations } = await setup();

      const detail = await conversations.getById(readBy(TEAMMATE));
      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: TEAMMATE });

      expect(detail).toMatchObject({
        title: "Release checklist",
        access: "open",
        isOwn: false,
        lastModel: "openai/gpt-5-mini",
      });
      expect(
        page.items.map(({ id, access, messageCount }) => ({ id, access, messageCount })),
      ).toEqual([{ id: TEAM_CONVERSATION, access: "open", messageCount: 4 }]);
    });
  });

  describe("when a teammate looks for a private conversation another member started", () => {
    /** @scenario "Picking private starts a conversation only its owner sees" */
    it("lists nothing of it and answers not found for it and its messages", async () => {
      const { conversations, messages } = await setup();

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: TEAMMATE });

      expect(page.items.map(({ id }) => id)).not.toContain(STARTER_PRIVATE);
      expect(await settled(conversations.getById(readBy(TEAMMATE, STARTER_PRIVATE)))).toMatchObject(
        { status: "rejected", reason: NOT_FOUND },
      );
      expect(
        await settled(
          messages.getAllByConversation({
            conversationId: STARTER_PRIVATE,
            projectId: PROJECT_ID,
            userId: TEAMMATE,
          }),
        ),
      ).toMatchObject({ status: "rejected", reason: NOT_FOUND });
    });
  });

  describe("when an administrator removes a permission between two reads", () => {
    /** @scenario "Membership is asked again on every read" */
    it("refuses the next read of the conversation and of its messages", async () => {
      const { conversations, messages, team, asked } = await setup();
      await expect(conversations.getById(readBy(TEAMMATE))).resolves.toMatchObject({
        access: "open",
      });

      team.delete(TEAMMATE);

      expect(await settled(conversations.getById(readBy(TEAMMATE)))).toMatchObject({
        status: "rejected",
        reason: NOT_FOUND,
      });
      expect(
        await settled(
          messages.getAllByConversation({
            conversationId: TEAM_CONVERSATION,
            projectId: PROJECT_ID,
            userId: TEAMMATE,
          }),
        ),
      ).toMatchObject({ status: "rejected", reason: NOT_FOUND });
      expect(asked.filter((userId) => userId === TEAMMATE)).toHaveLength(3);
    });
  });

  describe("when a member who is not on the team asks for it by id", () => {
    /** @scenario "A member who is not on the team cannot read a team conversation" */
    /** @scenario "Someone off the team who never took part in a team conversation sees none" */
    it("answers exactly as for a conversation that does not exist", async () => {
      const { conversations, messages } = await setup();

      const reads: (() => Promise<unknown>)[] = [
        () => conversations.getById(readBy(OUTSIDER)),
        () =>
          messages.getAllByConversation({
            conversationId: TEAM_CONVERSATION,
            projectId: PROJECT_ID,
            userId: OUTSIDER,
          }),
        () =>
          conversations.getEventsAfter({
            projectId: PROJECT_ID,
            conversationId: TEAM_CONVERSATION,
            userId: OUTSIDER,
            after: { acceptedAt: 0, eventId: "" },
          }),
        () => conversations.getById(readBy(OUTSIDER, "conv_never_existed")),
      ];

      for (const read of reads) {
        expect(await settled(read())).toMatchObject({ status: "rejected", reason: NOT_FOUND });
      }
      expect(await settled(conversations.findShownById(readBy(OUTSIDER)))).toEqual({
        status: "fulfilled",
        value: null,
      });
      expect(
        (await conversations.getPage({ projectId: PROJECT_ID, userId: OUTSIDER })).items,
      ).toEqual([]);
    });
  });

  describe("when the member who is not on the team sends a message to it", () => {
    /** @scenario "A member who is not on the team cannot write in a team conversation" */
    it("asks their membership and refuses as for a missing conversation, before any turn", async () => {
      const { conversations, teamGate, asked } = await setup();
      const { send, expectNoTurnStarted } = sendToTeamConversation({
        conversations,
        teamGate,
        userId: OUTSIDER,
      });

      // The not-found a read of a missing id gets: same code, nothing but the id it was asked.
      await expect(send()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expect(asked).toEqual([OUTSIDER]);
      expectNoTurnStarted();
    });
  });

  describe("when a team member who did not start it sends a message to it", () => {
    /** @scenario "A team member who did not start a team conversation posts in it" */
    it("asks their membership and takes the message in the team conversation", async () => {
      const { conversations, asked } = await setup();

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: TEAMMATE,
          conversationId: TEAM_CONVERSATION,
        }),
      ).resolves.toEqual({ id: TEAM_CONVERSATION, isNew: false, visibility: "team" });
      expect(asked).toEqual([TEAMMATE]);
    });
  });

  describe("when a team member who posted in it is taken off the team", () => {
    /** @scenario "A team member who loses membership mid-chat is refused on their next send" */
    it("refuses their next message as for a missing conversation, before any turn", async () => {
      const { conversations, teamGate, team, asked } = await setup();
      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: TEAMMATE,
          conversationId: TEAM_CONVERSATION,
        }),
      ).resolves.toMatchObject({ visibility: "team" });

      team.delete(TEAMMATE);
      const { send, expectNoTurnStarted } = sendToTeamConversation({
        conversations,
        teamGate,
        userId: TEAMMATE,
      });

      await expect(send()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expect(asked).toEqual([TEAMMATE, TEAMMATE]);
      expectNoTurnStarted();
    });
  });

  describe("when team Langy is switched off and a member who did not start it sends to it", () => {
    /** @scenario "Switching team Langy off hides team conversations and deletes none" */
    it("refuses it as for a missing conversation without asking membership", async () => {
      const { conversations, asked, setReleased } = await setup();
      setReleased(false);

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: TEAMMATE,
          conversationId: TEAM_CONVERSATION,
        }),
      ).rejects.toMatchObject({ ...NOT_FOUND, meta: { conversationId: TEAM_CONVERSATION } });
      expect(asked).toEqual([]);
    });
  });

  describe("when a team member sends a message to another member's private conversation", () => {
    /** @scenario "Someone else's private conversation still refuses with not owned" */
    it("refuses it as not owned without asking membership", async () => {
      const { conversations, asked } = await setup();

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: TEAMMATE,
          conversationId: STARTER_PRIVATE,
        }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_owned" });
      expect(asked).toEqual([]);
    });
  });

  describe("when a team member who did not send the running turn stops it", () => {
    /** @scenario "Any team member stops Langy's answer in a team conversation" */
    it("asks their membership and records the stop", async () => {
      const { conversations, teamGate, asked } = await setup({ teamTurnId: "turn_1" });
      const { stop, finalizeTurn } = stopTurnIn({ conversations, teamGate, userId: TEAMMATE });

      await stop();

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
      expect(asked).toEqual([TEAMMATE]);
    });
  });

  describe("when a former team member stops the turn they sent", () => {
    /** @scenario "Someone off the team cannot stop Langy's answer in a team conversation" */
    it("refuses as for a missing conversation and records no stop", async () => {
      const { conversations, teamGate, team } = await setup({ teamTurnId: "turn_1" });
      team.delete(TEAMMATE);
      const { stop, expectNoStop } = stopTurnIn({
        conversations,
        teamGate,
        userId: TEAMMATE,
        isTurnActor: true,
      });

      await expect(stop()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expectNoStop();
    });
  });

  describe("when someone stops a turn in a conversation that does not exist", () => {
    /** @scenario "Someone off the team cannot stop Langy's answer in a team conversation" */
    it("refuses it with the answer a team refusal gives, and records no stop", async () => {
      const { conversations, teamGate } = await setup();
      const { stop, expectNoStop } = stopTurnIn({
        conversations,
        teamGate,
        userId: TEAMMATE,
        conversationId: "conv_unknown",
      });

      expect(await settled(stop())).toMatchObject({
        status: "rejected",
        reason: { ...NOT_FOUND, meta: { conversationId: "conv_unknown" } },
      });
      expectNoStop();
    });
  });

  describe("when asking membership fails while a team member stops a turn", () => {
    /** @scenario "A membership check that fails refuses instead of answering" */
    it("refuses the stop as for a missing conversation and leaves the turn running", async () => {
      const { conversations, teamGate } = await setup({
        membershipFails: true,
        teamTurnId: "turn_1",
      });
      const { stop, expectNoStop } = stopTurnIn({ conversations, teamGate, userId: TEAMMATE });

      await expect(stop()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expectNoStop();
    });
  });

  describe("when team Langy is switched off and a team member stops a turn", () => {
    /** @scenario "Switching team Langy off hides team conversations and deletes none" */
    it("refuses the stop as for a missing conversation without asking membership", async () => {
      const { conversations, teamGate, asked } = await setup({
        released: false,
        teamTurnId: "turn_1",
      });
      const { stop, expectNoStop } = stopTurnIn({ conversations, teamGate, userId: TEAMMATE });

      await expect(stop()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expect(asked).toEqual([]);
      expectNoStop();
    });
  });

  describe("when team Langy is switched off and its starter stops the turn they sent", () => {
    /** @scenario "Its starter can still stop their own turn while team Langy is switched off" */
    it("records the stop without asking membership", async () => {
      const { conversations, teamGate, asked, releaseAsks } = await setup({
        released: false,
        teamTurnId: "turn_1",
      });
      const { stop, finalizeTurn } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        isTurnActor: true,
      });

      await stop();

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
      expect(releaseAsks).toEqual([`${STARTER}@organization_1`]);
      expect(asked).toEqual([]);
    });
  });

  describe("when asking membership fails while its starter stops the turn they sent", () => {
    /** @scenario "Its starter can still stop their own turn when their membership check fails" */
    it("records the stop", async () => {
      const { conversations, teamGate, asked } = await setup({
        membershipFails: true,
        teamTurnId: "turn_1",
      });
      const { stop, finalizeTurn } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        isTurnActor: true,
      });

      await stop();

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
      expect(asked).toEqual([STARTER]);
    });
  });

  describe("when membership fails while its starter stops their turn six minutes in", () => {
    /** @scenario "Its starter can still stop their own turn six minutes in when their membership check fails" */
    it("records the stop", async () => {
      const { conversations, teamGate } = await setup({
        membershipFails: true,
        teamTurnId: "turn_1",
      });
      let at = 1_760_000_000_000;
      const accessStore = lapsingTurnAccess({ now: () => at });
      await accessStore.grant({
        projectId: PROJECT_ID,
        conversationId: TEAM_CONVERSATION,
        turnId: "turn_1",
        userId: STARTER,
      });
      const { stop, finalizeTurn } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        accessStore,
      });

      at += 6 * 60_000;
      await expect(stop()).resolves.toBeUndefined();

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
    });
  });

  describe("when membership fails while its starter stops their turn fourteen minutes in", () => {
    /** @scenario "Its starter can still stop their own turn fourteen minutes in when their membership check fails" */
    it("records the stop", async () => {
      const { conversations, teamGate } = await setup({
        membershipFails: true,
        teamTurnId: "turn_1",
      });
      let at = 1_760_000_000_000;
      const accessStore = lapsingTurnAccess({ now: () => at });
      await accessStore.grant({
        projectId: PROJECT_ID,
        conversationId: TEAM_CONVERSATION,
        turnId: "turn_1",
        userId: STARTER,
      });
      const { stop, finalizeTurn } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        accessStore,
      });

      at += 14 * 60_000;
      await expect(stop()).resolves.toBeUndefined();

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
    });
  });

  describe("when asking membership never answers while a team member stops a turn", () => {
    /** @scenario "A membership check that does not answer in time counts as one that failed" */
    it("refuses the stop as for a missing conversation once the cap passes", async () => {
      const { conversations, teamGate } = await setup({
        membershipStalls: true,
        teamTurnId: "turn_1",
      });
      const { stop, expectNoStop } = stopTurnIn({ conversations, teamGate, userId: TEAMMATE });
      let outcome: PromiseSettledResult<void> | undefined;
      void Promise.allSettled([stop()]).then(([result]) => {
        outcome = result;
      });

      await vi.advanceTimersByTimeAsync(3_000);

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { ...NOT_FOUND, meta: { conversationId: TEAM_CONVERSATION } },
      });
      expectNoStop();
    });
  });

  describe("when asking membership never answers while its starter stops the turn they sent", () => {
    /** @scenario "A membership check that does not answer in time counts as one that failed" */
    /** @scenario "Its starter can still stop their own turn when their membership check fails" */
    it("records the stop once the cap passes", async () => {
      const { conversations, teamGate } = await setup({
        membershipStalls: true,
        teamTurnId: "turn_1",
      });
      const { stop, finalizeTurn } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        isTurnActor: true,
      });
      void stop();

      await vi.advanceTimersByTimeAsync(3_000);

      expect(finalizeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: TEAM_CONVERSATION, outcome: "stopped" }),
      );
    });
  });

  describe("when its starter, taken off the team, stops the turn they sent", () => {
    /** @scenario "Someone off the team cannot stop Langy's answer in a team conversation" */
    it("refuses the stop as for a missing conversation and leaves the turn running", async () => {
      const { conversations, teamGate, team, asked } = await setup({ teamTurnId: "turn_1" });
      team.delete(STARTER);
      const { stop, expectNoStop } = stopTurnIn({
        conversations,
        teamGate,
        userId: STARTER,
        isTurnActor: true,
      });

      await expect(stop()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expect(asked).toEqual([STARTER]);
      expectNoStop();
    });
  });

  describe("when a team member stops a turn in another member's private conversation", () => {
    /** @scenario Only someone who can control the conversation may stop its turn */
    /** @scenario "A stop in another member's private conversation answers as a missing one" */
    it("refuses it as for a missing conversation and records no stop", async () => {
      const { conversations, teamGate, asked } = await setup();
      const { stop, expectNoStop } = stopTurnIn({
        conversations,
        teamGate,
        userId: TEAMMATE,
        conversationId: STARTER_PRIVATE,
      });

      await expect(stop()).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: STARTER_PRIVATE },
      });
      expectNoStop();
      expect(asked).toEqual([]);
    });
  });

  describe("when its starter, still on the team, sends another message to it", () => {
    /** @scenario "The starter of a team conversation writes in it while still on the team" */
    it("takes the message in the team conversation", async () => {
      const { conversations, asked } = await setup();

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: TEAM_CONVERSATION,
        }),
      ).resolves.toEqual({ id: TEAM_CONVERSATION, isNew: false, visibility: "team" });
      expect(asked).toEqual([STARTER]);
    });
  });

  describe("when asking a person's membership fails", () => {
    /** @scenario "A membership check that fails refuses instead of answering" */
    it("refuses their read and write of a team conversation rather than answering", async () => {
      const { conversations } = await setup({ membershipFails: true });
      const outage = { message: "authz is down" };

      expect(await settled(conversations.getById(readBy(TEAMMATE)))).toMatchObject({
        status: "rejected",
        reason: outage,
      });
      // A send gets the answer a missing id gets, its starter's and a teammate's alike.
      for (const userId of [STARTER, TEAMMATE]) {
        await expect(
          conversations.ensureConversation({
            projectId: PROJECT_ID,
            userId,
            conversationId: TEAM_CONVERSATION,
          }),
        ).rejects.toMatchObject({ ...NOT_FOUND, meta: { conversationId: TEAM_CONVERSATION } });
      }
      // A private conversation never asks membership, so it still reads.
      await expect(conversations.getById(readBy(STARTER, STARTER_PRIVATE))).resolves.toMatchObject({
        access: "open",
      });
    });
  });

  describe("when asking membership fails while a person lists their conversations", () => {
    /** @scenario "An authz outage still lists a person's private conversations" */
    it("lists their private conversations and leaves every team one out", async () => {
      const { conversations, asked } = await setup({ membershipFails: true });

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: STARTER });
      const all = await conversations.getAll({ projectId: PROJECT_ID, userId: STARTER });

      expect(asked).toContain(STARTER);
      expect(page.items.map(({ id, access }) => ({ id, access }))).toEqual([
        { id: STARTER_PRIVATE, access: "open" },
      ]);
      expect(all.map(({ id }) => id)).toEqual([STARTER_PRIVATE]);
    });

    it("lists nothing to a teammate, who has no private conversation here", async () => {
      const { conversations } = await setup({ membershipFails: true });

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: TEAMMATE });

      expect(page.items).toEqual([]);
    });
  });

  describe("when its starter is no longer a team member", () => {
    /** @scenario "A closed team conversation is read without its messages" */
    /** @scenario "A team conversation shows as closed to someone who lost access" */
    it("lists it as closed with its title only and refuses its messages", async () => {
      const { conversations, messages, team } = await setup();
      team.delete(STARTER);

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: STARTER });
      const shown = await conversations.findShownById(readBy(STARTER));

      expect(
        page.items.map(({ id, title, access, messageCount }) => ({
          id,
          title,
          access,
          messageCount,
        })),
      ).toEqual([
        { id: TEAM_CONVERSATION, title: "Release checklist", access: "closed", messageCount: 0 },
        { id: STARTER_PRIVATE, title: "My notes", access: "open", messageCount: 0 },
      ]);
      expect(shown).toMatchObject({
        title: "Release checklist",
        access: "closed",
        messageCount: 0,
        lastModel: null,
        lastError: null,
        currentTurnId: null,
        eventCursor: null,
      });
      await expect(
        messages.getAllByConversation({
          conversationId: TEAM_CONVERSATION,
          projectId: PROJECT_ID,
          userId: STARTER,
        }),
      ).rejects.toMatchObject(NOT_FOUND);
      await expect(conversations.getById(readBy(STARTER))).rejects.toMatchObject(NOT_FOUND);
      await expect(conversations.getById(readBy(STARTER, STARTER_PRIVATE))).resolves.toMatchObject({
        access: "open",
      });
    });

    /** @scenario "A closed team conversation does not show when the team last worked in it" */
    it("shows neither when the team last worked in it nor whether a turn is running", async () => {
      const { conversations, store, team } = await setup();
      await store({
        ConversationId: TEAM_CONVERSATION,
        Visibility: "team",
        Title: "Release checklist",
        Status: "running",
        LastActivityAt: 90_000,
      });
      team.delete(STARTER);

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: STARTER });
      const shown = await conversations.findShownById(readBy(STARTER));
      const listed = page.items.find(({ id }) => id === TEAM_CONVERSATION);

      expect(listed?.lastActivityAt.epochMilliseconds).toBe(1_000);
      expect(shown?.lastActivityAt.epochMilliseconds).toBe(1_000);
      expect(shown && toDetailDto(shown)).not.toHaveProperty("status");
    });

    /** @scenario "A closed team conversation does not show when the team last worked in it" */
    it("pages the list one row at a time with neither order nor cursor following the team's activity", async () => {
      const { conversations, store, team } = await setup();
      await store({
        ConversationId: "conv_private_late",
        Title: "Later notes",
        LastActivityAt: 3_000,
      });
      const teamRows = async ({ first, second }: { first: number; second: number }) => {
        await store({
          ConversationId: TEAM_CONVERSATION,
          Visibility: "team",
          LastActivityAt: first,
        });
        await store({
          ConversationId: "conv_team_second",
          Visibility: "team",
          LastActivityAt: second,
          CreatedAt: 2_000,
        });
      };
      await teamRows({ first: 5_000, second: 50 });
      team.delete(STARTER);

      const before = await pageOneByOne({ conversations, userId: STARTER });
      await teamRows({ first: 9_000_000, second: 1 });
      const after = await pageOneByOne({ conversations, userId: STARTER });

      expect(after).toEqual(before);
      expect(before.listed).toEqual([
        { id: "conv_private_late", atMs: 3_000, access: "open" },
        { id: "conv_team_second", atMs: 2_000, access: "closed" },
        { id: TEAM_CONVERSATION, atMs: 1_000, access: "closed" },
        { id: STARTER_PRIVATE, atMs: 10, access: "open" },
      ]);
      expect(before.cursors).toEqual([
        { lastActivityAtMs: 3_000, id: "conv_private_late" },
        { lastActivityAtMs: 2_000, id: "conv_team_second" },
        { lastActivityAtMs: 1_000, id: TEAM_CONVERSATION },
        null,
      ]);
    });

    it("lists every row once, in a stable order, through ties within and across both halves", async () => {
      const { conversations, store, team } = await setup();
      await store({ ConversationId: "conv_p_a", LastActivityAt: 2_000 });
      await store({ ConversationId: "conv_p_b", LastActivityAt: 2_000 });
      await store({ ConversationId: "conv_p_quiet", LastActivityAt: null });
      await store({ ConversationId: "conv_t_a", Visibility: "team", CreatedAt: 2_000 });
      await store({ ConversationId: "conv_t_b", Visibility: "team", CreatedAt: 2_000 });
      team.delete(STARTER);

      const { listed } = await pageOneByOne({ conversations, userId: STARTER });

      // At one time the person's own rows list before their closed ones; each half by id.
      expect(listed.map(({ id }) => id)).toEqual([
        "conv_p_b",
        "conv_p_a",
        "conv_t_b",
        "conv_t_a",
        TEAM_CONVERSATION,
        STARTER_PRIVATE,
        "conv_p_quiet",
      ]);
    });

    it("takes no new message from them", async () => {
      const { conversations, team } = await setup();
      team.delete(STARTER);

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: TEAM_CONVERSATION,
        }),
      ).rejects.toMatchObject(NOT_FOUND);
      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: STARTER_PRIVATE,
        }),
      ).resolves.toEqual({ id: STARTER_PRIVATE, isNew: false, visibility: "private" });
    });
  });

  describe("when a team member asks to mark it shared", () => {
    it("refuses the request and the conversation stays unshared", async () => {
      const { conversations, updateConversationMetadata } = await setup();

      await expect(
        conversations.updateById({ ...readBy(STARTER), isShared: true, title: "Renamed" }),
      ).rejects.toMatchObject({ code: "validation_error" });

      expect(updateConversationMetadata).not.toHaveBeenCalled();
      await expect(conversations.getById(readBy(STARTER))).resolves.toMatchObject({
        isShared: false,
        title: "Release checklist",
      });
    });

    it("still lets a private conversation be shared, as today", async () => {
      const { conversations, updateConversationMetadata } = await setup();

      await conversations.updateById({ ...readBy(STARTER, STARTER_PRIVATE), isShared: true });

      expect(updateConversationMetadata).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: STARTER_PRIVATE, isShared: true }),
      );
    });
  });

  describe("when a private conversation is read", () => {
    it("asks neither the release nor team membership", async () => {
      const { conversations, asked, releaseAsks } = await setup();

      await conversations.getById(readBy(STARTER, STARTER_PRIVATE));

      expect(asked).toEqual([]);
      expect(releaseAsks).toEqual([]);
    });
  });
});

describe("given a team conversation its starter archived", () => {
  describe("when a resent message's read asks to carry its send there", () => {
    it("refuses it as an archived id instead of minting a fresh conversation", async () => {
      const { conversations, store } = await setup();
      await store({ ConversationId: TEAM_CONVERSATION, Visibility: "team", ArchivedAt: 2_000 });

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: TEAM_CONVERSATION,
          adoptUnknownId: true,
        }),
      ).rejects.toMatchObject({
        code: "langy_conversation_id_unadoptable",
        meta: { reason: "archived" },
      });
    });
  });
});

describe("given a team conversation and the starter's own private ones", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the starter clears all their conversations", () => {
    it("archives their private and shared ones and leaves the team's alone", async () => {
      const { conversations, store, commands } = await setup();
      await store({ ConversationId: STARTER_SHARED, IsShared: true, LastActivityAt: 5 });

      const result = await conversations.clearAllForUser({
        projectId: PROJECT_ID,
        userId: STARTER,
      });

      expect(result).toEqual({ deletedCount: 2 });
      const archived = commands.archiveConversation.mock.calls.map(([call]) => call.conversationId);
      expect(archived.toSorted()).toEqual([STARTER_PRIVATE, STARTER_SHARED].toSorted());
    });
  });

  describe("when the starter archives one conversation", () => {
    it("refuses the team conversation and archives a private one", async () => {
      const { conversations, commands } = await setup();

      await expect(conversations.deleteById(readBy(STARTER))).resolves.toBe(false);
      await expect(conversations.deleteById(readBy(STARTER, STARTER_PRIVATE))).resolves.toBe(true);

      expect(commands.archiveConversation.mock.calls.map(([call]) => call.conversationId)).toEqual([
        STARTER_PRIVATE,
      ]);
    });
  });

  describe("when a team member forks the team conversation", () => {
    it("refuses it and copies nothing", async () => {
      const { conversations, commands } = await setup();

      await expect(conversations.forkById(readBy(TEAMMATE))).rejects.toMatchObject({
        code: "validation_error",
      });

      expect(commands.forkConversation).not.toHaveBeenCalled();
      expect(commands.importMessage).not.toHaveBeenCalled();
    });

    it("still forks a private conversation, as today", async () => {
      const { conversations, commands } = await setup();

      const fork = await conversations.forkById(readBy(STARTER, STARTER_PRIVATE));

      expect(fork.conversation).toMatchObject({ visibility: "private", access: "open" });
      expect(commands.forkConversation).toHaveBeenCalledWith(
        expect.objectContaining({ sourceConversationId: STARTER_PRIVATE, userId: STARTER }),
      );
    });
  });

  describe("when team Langy is not released for the organisation", () => {
    /** @scenario "Switching team Langy off hides team conversations and deletes none" */
    it("refuses the starter's message to their team conversation, failing closed, before any turn", async () => {
      const { conversations, teamGate, asked } = await setup({ released: false });
      const { send, expectNoTurnStarted } = sendToTeamConversation({
        conversations,
        teamGate,
        userId: STARTER,
      });

      await expect(send()).rejects.toMatchObject(NOT_FOUND);
      expect(asked).toEqual([]);
      expectNoTurnStarted();
    });

    /** @scenario "Switching team Langy off hides team conversations and deletes none" */
    it("never asks membership and reads every team row as absent", async () => {
      const { conversations, messages, asked, releaseAsks } = await setup({ released: false });

      const page = await conversations.getPage({ projectId: PROJECT_ID, userId: STARTER });
      const teammateRead = await settled(conversations.getById(readBy(TEAMMATE)));
      const starterShown = await settled(conversations.findShownById(readBy(STARTER)));
      const starterMessages = await settled(
        messages.getAllByConversation({
          conversationId: TEAM_CONVERSATION,
          projectId: PROJECT_ID,
          userId: STARTER,
        }),
      );

      expect(page.items.map(({ id }) => id)).toEqual([STARTER_PRIVATE]);
      expect(teammateRead).toMatchObject({ status: "rejected", reason: NOT_FOUND });
      expect(starterShown).toEqual({ status: "fulfilled", value: null });
      expect(starterMessages).toMatchObject({ status: "rejected", reason: NOT_FOUND });
      expect(asked).toEqual([]);
      // Asked once per call under the project's organisation, however often a read retries.
      expect(releaseAsks).toEqual([
        `${STARTER}@organization_1`,
        `${TEAMMATE}@organization_1`,
        `${STARTER}@organization_1`,
        `${STARTER}@organization_1`,
      ]);
    });

    /** @scenario "Switching team Langy off hides team conversations and deletes none" */
    /** @scenario "Switching team Langy back on shows team conversations again" */
    it("hides the team row on read only: switching back on lists and reads it again", async () => {
      const { conversations, messages, setReleased, commands } = await setup({ released: true });
      const listed = async (userId: string) =>
        (await conversations.getPage({ projectId: PROJECT_ID, userId })).items;

      setReleased(false);
      expect((await listed(STARTER)).map(({ id }) => id)).toEqual([STARTER_PRIVATE]);
      setReleased(true);

      expect(await listed(TEAMMATE)).toContainEqual(
        expect.objectContaining({ id: TEAM_CONVERSATION, messageCount: 4, access: "open" }),
      );
      expect(await conversations.getById(readBy(TEAMMATE))).toMatchObject({
        title: "Release checklist",
      });
      expect(
        await settled(
          messages.getAllByConversation({
            conversationId: TEAM_CONVERSATION,
            projectId: PROJECT_ID,
            userId: TEAMMATE,
          }),
        ),
      ).toMatchObject({ status: "fulfilled" });
      expect(commands.archiveConversation).not.toHaveBeenCalled();
    });
  });
});
