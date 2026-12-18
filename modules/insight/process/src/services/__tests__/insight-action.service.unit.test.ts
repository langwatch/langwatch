/**
 * @vitest-environment node
 * A card's click and comment over the memory tier: the real insight pipeline and repositories,
 * and Langy's memory twin, which a test makes busy by hand.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import {
  createTenantId,
  EventSourcing,
  InMemoryProcessStore,
  type StateProjectionStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  deriveInsightInbox,
  type InsightAction,
  type InsightClicker,
  type InsightFiledEventData,
} from "@langwatch/insight-contract";
import { generate, KSUID_RESOURCES } from "@langwatch/ksuid";
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it } from "vitest";

import { type InsightLangyChannel, StubInsightChannels } from "../../channels/insight.channels.ts";
import { MemoryInsightCardPostChannel } from "../../channels/memory/memory.insight-card-post.channel.ts";
import type { InsightDailyScheduleState } from "../../eventing/insight-daily-schedule.projection.ts";
import { buildInsightPipeline } from "../../eventing/insight.pipeline.ts";
import { MemoryInsightRepositories } from "../../repositories/memory/memory.insight.repositories.ts";
import { dailyScheduleId } from "../../rules/insight-daily-run.rules.ts";
import { InsightActionService } from "../insight-action.service.ts";
import { InsightCommandsService } from "../insight-commands.service.ts";
import { InsightService } from "../insight.service.ts";

const PROJECT = "project-1";
const OWNER = "user-owner";
const OTHER = "user-other";
const TITLE = "Checkout errors doubled";
const ACTION_FRAMING = `I approved this action Langy proposed on the insight "${TITLE}". Langy's proposal:`;
const BOARD = { id: "dashboard-1", name: "Checkout", widget: null };
const SOURCE = { conversationId: "conversation-filed", messageId: "message-1" };
const SCHEDULE_CONVERSATION = "conversation-schedule";
const CLICKER: InsightClicker = { userId: OWNER, name: "Owner", email: "owner@example.com" };

const FIX_IT: InsightAction = {
  id: "a_0000000001",
  label: "Fix it",
  prompt: "Roll back the deploy",
};
const NOT_NEEDED: InsightAction = { id: "a_0000000002", label: "Not needed", prompt: "" };
const ROLL_BACK: InsightAction = {
  id: "a_0000000003",
  label: "Roll back",
  prompt: "Roll back to yesterday's build",
};

const opened: EventSourcing[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((eventing) => eventing.close()));
});

/** One project over the memory tier, with Langy answering through the given channel. */
function world({ langy }: { langy: InsightLangyChannel }) {
  const repositories = MemoryInsightRepositories.create();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  opened.push(eventing);
  const commands = InsightCommandsService.create();
  commands.connect(
    eventing.register(
      buildInsightPipeline({
        insightStore: repositories.insightProjection,
        readerStore: repositories.insightReaderProjection,
      }),
    ).commands,
  );
  const inbox = InsightService.create({ insights: repositories.insights, commands });
  const actions = InsightActionService.create({
    insights: repositories.insights,
    schedules: repositories.dailySchedules,
    commands,
    langy,
  });

  return {
    actions,
    /** Files an insight as a run does, for the owner, holding "Fix it" and "Not needed". */
    file: async (card: Partial<InsightFiledEventData> = {}): Promise<string> => {
      const insightId = generate(KSUID_RESOURCES.INSIGHT).toString();
      await commands.fileInsight({
        tenantId: PROJECT,
        occurredAt: nowInstant().epochMilliseconds,
        insightId,
        title: TITLE,
        body: "Checkout errors doubled overnight.",
        tone: "bad",
        topic: null,
        validDays: 7,
        lwql: null,
        replay: null,
        source: SOURCE,
        board: BOARD,
        filedVia: "run",
        ownerUserId: OWNER,
        filedByUserId: null,
        findingKey: null,
        actions: [FIX_IT, NOT_NEEDED],
        draft: null,
        ...card,
      });
      return insightId;
    },
    /** A later run that found it still true, with the actions it proposes now. */
    renew: async ({
      insightId,
      actions: renewed,
    }: {
      insightId: string;
      actions: InsightAction[];
    }) =>
      commands.renewInsight({
        tenantId: PROJECT,
        occurredAt: nowInstant().epochMilliseconds + 1,
        insightId,
        body: "Checkout errors are still doubled.",
        tone: "bad",
        validDays: 7,
        replay: null,
        source: SOURCE,
        actions: renewed,
        draft: null,
      }),
    /** The owner's daily run on the board, whose first settled run talked in this conversation. */
    scheduleTalksIn: (conversationId: string) =>
      storeSchedule({ store: repositories.dailyScheduleProjection, conversationId }),
    folderOf: async (insightId: string) => {
      const entries = await inbox.findForReader({ projectId: PROJECT, userId: OWNER });
      const folders = deriveInsightInbox({ entries, now: nowInstant().epochMilliseconds });
      return (["inbox", "postponed", "stale", "archived"] as const).find((folder) =>
        folders[folder].some((entry) => entry.id === insightId),
      );
    },
  };
}

async function storeSchedule({
  store,
  conversationId,
}: {
  store: StateProjectionStore<InsightDailyScheduleState>;
  conversationId: string;
}): Promise<void> {
  const now = nowInstant().epochMilliseconds;
  const state: InsightDailyScheduleState = {
    userId: OWNER,
    boardKind: "dashboard",
    boardId: BOARD.id,
    boardName: BOARD.name,
    state: "on",
    offReason: null,
    hour: null,
    timezone: null,
    maxInsights: null,
    lastRunId: null,
    lastRunAt: null,
    lastRunOutcome: null,
    lastRunReason: null,
    lastRunFiled: null,
    lastRunRenewed: null,
    lastRunConversationId: conversationId,
    conversationId,
    consecutiveSkips: 0,
    skipStreakSlot: null,
  };
  const scheduleId = dailyScheduleId({
    projectId: PROJECT,
    userId: OWNER,
    board: { kind: "dashboard", id: BOARD.id },
  });
  await store.store(
    {
      state,
      cursor: { acceptedAt: now, eventId: "event-settled" },
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
      version: "2026-12-18",
    },
    { aggregateId: scheduleId, tenantId: createTenantId(PROJECT) },
  );
}

const click = (insightId: string, action: InsightAction, clickId: string) => ({
  projectId: PROJECT,
  insightId,
  actionId: action.id,
  clickId,
  userId: OWNER,
  clicker: CLICKER,
});

describe("given a run's insight whose schedule talks to Langy in its own conversation", () => {
  describe("when the owner clicks Fix it once", () => {
    /** @scenario "Clicking an action posts the framed stored prompt as the clicker" */
    it("posts the framing line, a blank line and the stored prompt, as the owner, in the schedule's conversation", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, scheduleTalksIn } = world({ langy });
      await scheduleTalksIn(SCHEDULE_CONVERSATION);
      const insightId = await file();

      const run = await actions.run(click(insightId, FIX_IT, "click-0001"));

      expect(run).toEqual({
        outcome: "sent",
        status: "started",
        turnId: "turn-1",
        conversationId: SCHEDULE_CONVERSATION,
      });
      expect(langy.posts).toEqual([
        {
          projectId: PROJECT,
          conversationId: SCHEDULE_CONVERSATION,
          session: { user: { id: OWNER, name: "Owner", email: "owner@example.com" } },
          text: `${ACTION_FRAMING}\n\nRoll back the deploy`,
          idempotencyKey: `insight-action:${insightId}:${FIX_IT.id}:click-0001`,
          provenance: { origin: "insight-action", proposedBy: "langy" },
        },
      ]);
    });
  });

  describe("when the insight holds a draft and the owner clicks Create it", () => {
    /** @scenario "The draft follows the prompt when the insight has one" */
    it("posts the stored prompt and then the draft under its header", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const createIt: InsightAction = {
        id: "a_0000000004",
        label: "Create it",
        prompt: "Post this in #ops",
      };
      const insightId = await file({
        actions: [createIt],
        draft: { body: "Checkout errors doubled; rolling back.", header: "Message to #ops" },
      });

      await actions.run(click(insightId, createIt, "click-0001"));

      expect(langy.posts.map(({ text }) => text)).toEqual([
        `${ACTION_FRAMING}\n\nPost this in #ops\n\n` +
          "The draft on the card (Message to #ops):\n\nCheckout errors doubled; rolling back.",
      ]);
    });
  });

  describe("when the owner edits the draft's body on the card and clicks Create it", () => {
    /** @scenario "An edited draft is what is sent" */
    it("posts the edited body under the same header, and a click without an edit the stored one", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const createIt: InsightAction = {
        id: "a_0000000004",
        label: "Create it",
        prompt: "Post this in #ops",
      };
      const insightId = await file({
        actions: [createIt],
        draft: { body: "Checkout errors doubled; rolling back.", header: "Message to #ops" },
      });

      await actions.run({
        ...click(insightId, createIt, "click-0001"),
        editedDraft: "Checkout errors doubled; we are rolling back now.",
      });
      await actions.run(click(insightId, createIt, "click-0002"));

      expect(langy.posts.map(({ text }) => text)).toEqual([
        `${ACTION_FRAMING}\n\nPost this in #ops\n\n` +
          "The draft on the card (Message to #ops), as I edited it:\n\n" +
          "Checkout errors doubled; we are rolling back now.",
        `${ACTION_FRAMING}\n\nPost this in #ops\n\n` +
          "The draft on the card (Message to #ops):\n\nCheckout errors doubled; rolling back.",
      ]);
    });
  });

  describe("when an edited draft comes with a click on an insight that has no draft", () => {
    it("posts the stored prompt alone", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const insightId = await file();

      await actions.run({ ...click(insightId, FIX_IT, "click-0001"), editedDraft: "Hi team." });

      expect(langy.posts.map(({ text }) => text)).toEqual([
        `${ACTION_FRAMING}\n\nRoll back the deploy`,
      ]);
    });
  });

  describe("when the same click is sent twice with one click id", () => {
    /** @scenario "The same click id posts once" */
    it("posts once, and both answers name the same turn", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const insightId = await file();

      const first = await actions.run(click(insightId, FIX_IT, "click-0001"));
      const again = await actions.run(click(insightId, FIX_IT, "click-0001"));

      expect(langy.posts).toHaveLength(1);
      expect(again).toEqual(first);
    });
  });

  describe("when the owner clicks twice, each with its own click id", () => {
    /** @scenario "Two clicks post twice" */
    it("posts twice", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const insightId = await file();

      await actions.run(click(insightId, FIX_IT, "click-0001"));
      await actions.run(click(insightId, FIX_IT, "click-0002"));

      expect(langy.posts).toHaveLength(2);
    });
  });

  describe("when a later run replaced the actions and the owner clicks the Fix it they saw", () => {
    /** @scenario "An action the insight no longer has sends nothing" */
    it("answers insight_action_not_found and posts nothing", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, renew } = world({ langy });
      const insightId = await file();
      await renew({ insightId, actions: [ROLL_BACK] });

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).rejects.toMatchObject({
        code: "insight_action_not_found",
        httpStatus: 404,
      });
      expect(langy.posts).toEqual([]);
    });
  });

  describe("when the owner clicks Not needed, whose prompt is empty", () => {
    /** @scenario "Not needed marks the card done and posts nothing" */
    it("moves the insight to their Archived folder and posts nothing", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, folderOf } = world({ langy });
      const insightId = await file();

      const run = await actions.run(click(insightId, NOT_NEEDED, "click-0001"));

      expect(run).toEqual({ outcome: "dismissed" });
      expect(await folderOf(insightId)).toBe("archived");
      expect(langy.posts).toEqual([]);
    });
  });

  describe("when Langy is answering in the schedule's conversation and does not queue", () => {
    /** @scenario "A busy conversation refuses the click and a later click works" */
    it("answers insight_langy_busy (409) and posts nothing; a new click once it is free posts", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, scheduleTalksIn } = world({ langy });
      await scheduleTalksIn(SCHEDULE_CONVERSATION);
      const insightId = await file();
      langy.setBusy({ conversationId: SCHEDULE_CONVERSATION, mode: "refuse" });

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).rejects.toMatchObject({
        code: "insight_langy_busy",
        httpStatus: 409,
      });
      expect(langy.posts).toEqual([]);

      langy.setFree({ conversationId: SCHEDULE_CONVERSATION });
      await expect(actions.run(click(insightId, FIX_IT, "click-0002"))).resolves.toMatchObject({
        outcome: "sent",
        status: "started",
      });
      expect(langy.posts).toHaveLength(1);
    });
  });

  describe("when Langy is answering in the schedule's conversation and queues new messages", () => {
    /** @scenario "A queued click is reported as queued" */
    it("answers sent with status queued", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, scheduleTalksIn } = world({ langy });
      await scheduleTalksIn(SCHEDULE_CONVERSATION);
      const insightId = await file();
      langy.setBusy({ conversationId: SCHEDULE_CONVERSATION, mode: "queue" });

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).resolves.toMatchObject({
        outcome: "sent",
        status: "queued",
        conversationId: SCHEDULE_CONVERSATION,
      });
    });
  });

  describe("when the owner sends a comment twice with one click id", () => {
    /** @scenario "A comment is posted to Langy once per click" */
    it("posts the comment once, after the comment framing line, as the owner", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const insightId = await file();
      const comment = {
        projectId: PROJECT,
        insightId,
        clickId: "comment-0001",
        text: "Was this the Tuesday deploy?",
        userId: OWNER,
        clicker: CLICKER,
      };

      await actions.comment(comment);
      await actions.comment(comment);

      expect(langy.posts).toEqual([
        {
          projectId: PROJECT,
          conversationId: SOURCE.conversationId,
          session: { user: { id: OWNER, name: "Owner", email: "owner@example.com" } },
          text: `I commented on the insight "${TITLE}":\n\nWas this the Tuesday deploy?`,
          idempotencyKey: `insight-comment:${insightId}:comment-0001`,
          provenance: { origin: "insight-comment", proposedBy: "person" },
        },
      ]);
    });
  });
});

describe("given a run's insight whose schedule has a conversation, and one whose schedule has none", () => {
  describe("when the owner clicks an action on each", () => {
    /** @scenario "A run-filed insight posts into its schedule's conversation, else its own" */
    it("posts the first into the schedule's conversation and the second into its own", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, scheduleTalksIn } = world({ langy });
      await scheduleTalksIn(SCHEDULE_CONVERSATION);
      const scheduled = await file();
      const elsewhere = await file({ board: { ...BOARD, id: "dashboard-unscheduled" } });

      await actions.run(click(scheduled, FIX_IT, "click-0001"));
      await actions.run(click(elsewhere, FIX_IT, "click-0002"));

      expect(langy.posts.map(({ conversationId }) => conversationId)).toEqual([
        SCHEDULE_CONVERSATION,
        SOURCE.conversationId,
      ]);
    });
  });
});

describe("given an insight with no schedule conversation and no source conversation", () => {
  describe("when the owner clicks an action with a prompt", () => {
    /** @scenario "An insight without a conversation to post into refuses the click" */
    it("answers insight_conversation_missing and posts nothing", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const insightId = await file({ source: null });

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).rejects.toMatchObject({
        code: "insight_conversation_missing",
      });
      expect(langy.posts).toEqual([]);
    });
  });
});

describe("given an insight another member owns", () => {
  describe("when a member runs one of its actions", () => {
    /** @scenario "Another person's insight cannot be acted on" */
    it("answers insight_not_found and posts nothing", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file } = world({ langy });
      const theirs = await file({ ownerUserId: OTHER });

      await expect(actions.run(click(theirs, FIX_IT, "click-0001"))).rejects.toMatchObject({
        code: "insight_not_found",
      });
      expect(langy.posts).toEqual([]);
    });
  });
});

describe("given the module's live channels", () => {
  describe("when the owner clicks an action with a prompt", () => {
    /** @scenario "The live adapter is a stub until Langy's side lands" */
    it("answers insight_langy_unavailable", async () => {
      const { actions, file } = world({ langy: StubInsightChannels.create().langy });
      const insightId = await file();

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).rejects.toMatchObject({
        code: "insight_langy_unavailable",
        httpStatus: 503,
      });
    });
  });
});
