/**
 * @vitest-environment node
 * A click on a card's action over the memory tier: what it posts to Langy, once per click id,
 * and what a renewal changes.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import type { InsightAction } from "@langwatch/insight-contract";
import { afterEach, describe, expect, it } from "vitest";

import { MemoryInsightCardPostChannel } from "../../channels/memory/memory.insight-card-post.channel.ts";
import {
  ACTION_FRAMING,
  click,
  closeWorlds,
  FIX_IT,
  NOT_NEEDED,
  OWNER,
  PROJECT,
  ROLL_BACK,
  SCHEDULE_CONVERSATION,
  world,
} from "./insight-action.fixture.ts";

afterEach(closeWorlds);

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

  describe("when a renewal dropped Fix it after a click on it was accepted, and that click is retried", () => {
    /** @scenario "A retried click answers its first turn after a renewal dropped the action" */
    it("answers the first turn and posts nothing new, while a new click on Fix it is refused", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, renew } = world({ langy });
      const insightId = await file();
      const first = await actions.run(click(insightId, FIX_IT, "click-0001"));
      await renew({ insightId, actions: [ROLL_BACK] });

      await expect(actions.run(click(insightId, FIX_IT, "click-0001"))).resolves.toEqual(first);
      await expect(actions.run(click(insightId, FIX_IT, "click-0002"))).rejects.toMatchObject({
        code: "insight_action_not_found",
      });
      expect(langy.posts).toHaveLength(1);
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
});
