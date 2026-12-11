/**
 * Who reads a team conversation: its team, asked live; a starter who left sees it closed.
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { LangyConversationStateData } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import { LangyMessageService } from "../../../../services/langy-message.service.ts";
import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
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
}: {
  released?: boolean;
  /** Asking membership throws, as an authz outage would. */
  membershipFails?: boolean;
} = {}) {
  const repositories = MemoryLangyRepositories.create();
  const store = async (state: Partial<LangyConversationStateData> & { ConversationId: string }) =>
    repositories.conversationState.store(
      {
        state: conversationState(state),
        cursor: { acceptedAt: 1_000, eventId: `evt_${state.ConversationId}` },
        occurredAt: 1_000,
        createdAt: 1_000,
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
  });
  await store({ ConversationId: STARTER_PRIVATE, Title: "My notes", LastActivityAt: 10 });

  /** Who holds the team key right now: an administrator edits it mid-test. */
  const team = new Set([STARTER, TEAMMATE]);
  const asked: string[] = [];
  const releaseAsks: string[] = [];
  const teamGate = LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => "organization_1" },
    team: {
      isTeamReleasedFor: async ({ userId, organizationId }) => {
        releaseAsks.push(`${userId}@${organizationId}`);
        return released;
      },
      isTeamMember: async ({ userId }) => {
        asked.push(userId);
        if (membershipFails) throw new Error("authz is down");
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
    asked,
    releaseAsks,
    commands,
    updateConversationMetadata: commands.updateConversationMetadata,
  };
}

/** A read the dispatch window retries before answering not found, run past its waits. */
async function settled<T>(read: Promise<T>): Promise<PromiseSettledResult<T>> {
  const outcome = Promise.allSettled([read]).then(([result]) => result!);
  await vi.runAllTimersAsync();
  return outcome;
}

const readBy = (userId: string, id = TEAM_CONVERSATION) => ({ id, projectId: PROJECT_ID, userId });

describe("given a team conversation in the project", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when a team member who did not start it reads it", () => {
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

  describe("when an administrator removes a permission between two reads", () => {
    /** @scenario "Membership is asked again on every read" */
    it("refuses the next read", async () => {
      const { conversations, team, asked } = await setup();
      await expect(conversations.getById(readBy(TEAMMATE))).resolves.toMatchObject({
        access: "open",
      });

      team.delete(TEAMMATE);

      expect(await settled(conversations.getById(readBy(TEAMMATE)))).toMatchObject({
        status: "rejected",
        reason: NOT_FOUND,
      });
      expect(asked.filter((userId) => userId === TEAMMATE)).toHaveLength(2);
    });
  });

  describe("when a member who is not on the team asks for it by id", () => {
    /** @scenario "A member who is not on the team cannot read a team conversation" */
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
      const { conversations, asked } = await setup();
      const send = (conversationId: string) =>
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: OUTSIDER,
          conversationId,
        });

      // The not-found a read of a missing id gets: same code, nothing but the id it was asked.
      await expect(send(TEAM_CONVERSATION)).rejects.toMatchObject({
        ...NOT_FOUND,
        meta: { conversationId: TEAM_CONVERSATION },
      });
      expect(asked).toEqual([OUTSIDER]);
    });

    it("still refuses a team member who did not start it, until teammates can post", async () => {
      const { conversations } = await setup();

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: TEAMMATE,
          conversationId: TEAM_CONVERSATION,
        }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_owned" });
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
      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: TEAM_CONVERSATION,
        }),
      ).rejects.toMatchObject(outage);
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
      expect(shown?.status).toBe("active");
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
    /** @scenario "Sharing a team conversation is refused" */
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
    it("refuses the starter's message to their team conversation, failing closed", async () => {
      const { conversations, asked } = await setup({ released: false });

      await expect(
        conversations.ensureConversation({
          projectId: PROJECT_ID,
          userId: STARTER,
          conversationId: TEAM_CONVERSATION,
        }),
      ).rejects.toMatchObject(NOT_FOUND);
      expect(asked).toEqual([]);
    });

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
  });
});
