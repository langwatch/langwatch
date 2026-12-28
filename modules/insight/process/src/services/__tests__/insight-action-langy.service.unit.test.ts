/**
 * @vitest-environment node
 * Where a card's click or comment goes in Langy and how Langy answers it: busy or queued, the
 * conversation it posts into and a retry's receipt, another member's insight, the live stub.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import { afterEach, describe, expect, it } from "vitest";

import { StubInsightChannels } from "../../channels/insight.channels.ts";
import { MemoryInsightCardPostChannel } from "../../channels/memory/memory.insight-card-post.channel.ts";
import {
  BOARD,
  click,
  CLICKER,
  closeWorlds,
  FIX_IT,
  OTHER,
  OWNER,
  PROJECT,
  SCHEDULE_CONVERSATION,
  SOURCE,
  TITLE,
  world,
} from "./insight-action.fixture.ts";

afterEach(closeWorlds);

describe("given a run's insight whose schedule talks to Langy in its own conversation", () => {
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

describe("given a run's insight whose schedule had no conversation when the owner clicked and commented", () => {
  describe("when the schedule gains one and the same click and comment are retried", () => {
    /** @scenario "A retry answers the conversation its post went to" */
    it("answers the conversation the first posts went to and posts nothing new", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, scheduleTalksIn } = world({ langy });
      const insightId = await file();
      const comment = {
        projectId: PROJECT,
        insightId,
        clickId: "comment-0001",
        text: "Was this the Tuesday deploy?",
        userId: OWNER,
        clicker: CLICKER,
      };
      await actions.run(click(insightId, FIX_IT, "click-0001"));
      await actions.comment(comment);
      await scheduleTalksIn(SCHEDULE_CONVERSATION);

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).resolves.toMatchObject({
        outcome: "sent",
        conversationId: SOURCE.conversationId,
      });
      await expect(actions.comment(comment)).resolves.toMatchObject({
        conversationId: SOURCE.conversationId,
      });
      await expect(actions.run(click(insightId, FIX_IT, "click-0002"))).resolves.toMatchObject({
        conversationId: SCHEDULE_CONVERSATION,
      });
      expect(langy.posts.map(({ conversationId }) => conversationId)).toEqual([
        SOURCE.conversationId,
        SOURCE.conversationId,
        SCHEDULE_CONVERSATION,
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
        fault: "platform",
      });
    });
  });
});
