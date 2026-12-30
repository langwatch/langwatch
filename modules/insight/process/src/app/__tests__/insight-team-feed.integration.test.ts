/**
 * @vitest-environment node
 * The team feed over the installed module and the memory tier: who reads a team insight and a
 * personal one, the lookup by turn source, and each member's reactions.
 * @see modules/insight/specs/insight-team-feed.feature
 */
import { INSIGHT_ACTION_ID_PATTERN, type InsightTurnSource } from "@langwatch/insight-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  filing,
  installInsight,
  type InstalledInsight,
  OTHER_PROJECT,
  PROJECT,
} from "./insight.fixture.ts";

const MEMBER_A = "user-member-a";
const MEMBER_B = "user-member-b";
const MEMBER_C = "user-member-c";
const FIX_IT = "a_0123456789";

const sourceOf = (monitorId: string, idempotencyKey = "k1"): InsightTurnSource => ({
  kind: "evaluation_investigation",
  ref: { monitorId, idempotencyKey },
});

let installed: InstalledInsight | undefined;

afterEach(async () => {
  await installed?.stop();
  installed = undefined;
});

/** A team insight filed as a team turn will, through the pipeline's own command. */
const fileTeam = (
  world: InstalledInsight,
  card: { turnSource?: InsightTurnSource; projectId?: string } = {},
) => world.fileByRun({ ownerUserId: null, audience: "team", ...card });

describe("given a team insight filed by member A's team Langy turn", () => {
  describe("when members A, B and C read their feeds", () => {
    /** @scenario "A team insight shows in every member's Team feed and in no personal feed" */
    it("shows it to each of them in the Team feed and in nobody's personal feed", async () => {
      installed = await installInsight();
      const { app } = installed;
      const filed = await app.fileTeamInsight({
        ...filing(),
        turn: { conversationId: "conversation-team", turnId: "turn-1" },
      });

      for (const userId of [MEMBER_A, MEMBER_B, MEMBER_C]) {
        const team = await app.findTeamInsights({ projectId: PROJECT, userId });
        expect(team.map(({ id }) => id)).toEqual([filed.id]);
        expect(await app.findInsights({ projectId: PROJECT, userId })).toEqual([]);
      }
    });
  });
});

describe("given a team Langy turn that proposes the actions Fix it and Not needed", () => {
  const TURN = { conversationId: "conversation-team", turnId: "turn-1" };
  const FIX_IT_PROPOSED = { label: "Fix it", prompt: "Find the deploy behind the errors." };
  const NOT_NEEDED = { label: "Not needed", prompt: "" };

  describe("when it files a team insight through InsightApi.fileTeamInsight", () => {
    /** @scenario "A team insight files with the buttons Langy wrote for it" */
    it("shows both to every member in the Team feed, Fix it first, with minted ids", async () => {
      installed = await installInsight();
      const { app } = installed;

      const filed = await app.fileTeamInsight({
        ...filing(),
        actions: [FIX_IT_PROPOSED, NOT_NEEDED],
        turn: TURN,
      });

      const minted = [
        { id: expect.stringMatching(INSIGHT_ACTION_ID_PATTERN), ...FIX_IT_PROPOSED },
        { id: expect.stringMatching(INSIGHT_ACTION_ID_PATTERN), ...NOT_NEEDED },
      ];
      expect(filed.actions).toEqual(minted);
      for (const userId of [MEMBER_A, MEMBER_B, MEMBER_C]) {
        const team = await app.findTeamInsights({ projectId: PROJECT, userId });
        expect(team).toEqual([expect.objectContaining({ id: filed.id, actions: filed.actions })]);
      }
    });
  });

  describe("when it files a team insight while release_insight_actions is off", () => {
    /** @scenario "A team insight filed while card actions are off carries no buttons" */
    it("files it with no actions, and every member reads it with none", async () => {
      installed = await installInsight({ isActionsEnabled: false });
      const { app } = installed;

      const filed = await app.fileTeamInsight({
        ...filing(),
        actions: [FIX_IT_PROPOSED, NOT_NEEDED],
        turn: TURN,
      });

      expect(filed.actions).toEqual([]);
      for (const userId of [MEMBER_A, MEMBER_B, MEMBER_C]) {
        const team = await app.findTeamInsights({ projectId: PROJECT, userId });
        expect(team).toEqual([expect.objectContaining({ id: filed.id, actions: [] })]);
      }
    });
  });

  describe("when one of its actions has a label longer than 40 characters", () => {
    /** @scenario "A team filing with a bad action is refused and files nothing" */
    it("refuses it with validation_error naming that action, and files nothing", async () => {
      installed = await installInsight();
      const { app } = installed;
      const tooLong = { label: "Roll back the checkout deploy behind the errors", prompt: "" };

      await expect(
        app.fileTeamInsight({ ...filing(), actions: [FIX_IT_PROPOSED, tooLong], turn: TURN }),
      ).rejects.toMatchObject({
        code: "validation_error",
        meta: {
          fieldErrors: {
            "actions.1": [expect.stringContaining("label longer than 40 characters")],
          },
        },
      });
      for (const userId of [MEMBER_A, MEMBER_B]) {
        expect(await app.findTeamInsights({ projectId: PROJECT, userId })).toEqual([]);
      }
    });
  });
});

describe("given member A saved a personal insight from a chat", () => {
  describe("when members A and B read their feeds", () => {
    /** @scenario "A personal insight still shows only to its owner" */
    it("shows it to A alone, and answers B's read by id as an unknown insight", async () => {
      installed = await installInsight();
      const { app } = installed;
      const saved = await app.fileInsight({ ...filing(), userId: MEMBER_A });

      const mine = await app.findInsights({ projectId: PROJECT, userId: MEMBER_A });
      expect(mine.map(({ id }) => id)).toEqual([saved.id]);
      expect(await app.findInsights({ projectId: PROJECT, userId: MEMBER_B })).toEqual([]);
      expect(await app.findTeamInsights({ projectId: PROJECT, userId: MEMBER_B })).toEqual([]);
      await expect(
        app.getInsightForAgent({ projectId: PROJECT, insightId: saved.id, userId: MEMBER_B }),
      ).rejects.toMatchObject({ code: "insight_not_found" });
    });
  });
});

describe("given a team insight filed with the source monitorId m1, idempotencyKey k1", () => {
  describe("when InsightApi.findBySource is asked for that project and source", () => {
    /** @scenario "findBySource returns the insight for its source" */
    it("returns that insight", async () => {
      installed = await installInsight();
      const insightId = await fileTeam(installed, { turnSource: sourceOf("m1") });

      const found = await installed.app.findBySource({
        projectId: PROJECT,
        source: sourceOf("m1"),
      });

      expect(found).toEqual([
        expect.objectContaining({ id: insightId, turnSource: sourceOf("m1") }),
      ]);
    });
  });

  describe("when it is asked for another idempotency key, or for another project", () => {
    /** @scenario "findBySource returns nothing for an unknown source or another project" */
    it("returns nothing for either", async () => {
      installed = await installInsight();
      await fileTeam(installed, { turnSource: sourceOf("m1") });
      const { app } = installed;

      expect(await app.findBySource({ projectId: PROJECT, source: sourceOf("m1", "k9") })).toEqual(
        [],
      );
      expect(await app.findBySource({ projectId: OTHER_PROJECT, source: sourceOf("m1") })).toEqual(
        [],
      );
    });
  });
});

describe("given two team insights and what members A and B did on them", () => {
  /** A opened and kept the first; B pressed Fix it on the first and postponed the second. */
  async function reacted() {
    installed = await installInsight();
    const world = installed;
    const { app } = world;
    const first = await fileTeam(world, { turnSource: sourceOf("m1") });
    const second = await fileTeam(world, { turnSource: sourceOf("m2") });
    await app.markInsightsSeen({ projectId: PROJECT, insightIds: [first], userId: MEMBER_A });
    await app.keepInsight({ projectId: PROJECT, insightId: first, userId: MEMBER_A });
    await world.actOn({
      insightId: first,
      userId: MEMBER_B,
      actionId: FIX_IT,
      kind: "action",
      clickId: "click-0001",
    });
    await app.postponeInsight({ projectId: PROJECT, insightId: second, userId: MEMBER_B, days: 3 });
    return { app, first, second };
  }

  describe("when InsightApi.getReactions is asked for both", () => {
    /** @scenario "getReactions returns each member's opened, reacted and acted" */
    it("returns each member's opened, reaction and act, with when, and nothing for C", async () => {
      const { app, first, second } = await reacted();

      const reactions = await app.getReactions({ projectId: PROJECT, insightIds: [first, second] });

      const of = (insightId: string) => reactions.find((each) => each.insightId === insightId);
      expect(of(first)?.members).toEqual([
        expect.objectContaining({
          userId: MEMBER_A,
          openedAt: expect.any(Number),
          reaction: "kept",
          reactedAt: expect.any(Number),
          actedAt: null,
        }),
        expect.objectContaining({
          userId: MEMBER_B,
          openedAt: null,
          reaction: null,
          actedAt: expect.any(Number),
          actionKind: "action",
          actionId: FIX_IT,
        }),
      ]);
      expect(of(second)?.members).toEqual([
        expect.objectContaining({
          userId: MEMBER_B,
          reaction: "postponed",
          reactedAt: expect.any(Number),
          postponedUntil: expect.any(Number),
        }),
      ]);
      const everyone = reactions.flatMap(({ members }) => members.map(({ userId }) => userId));
      expect(everyone).not.toContain(MEMBER_C);
    });
  });

  describe("when it is asked for both, filtered by the first one's source", () => {
    /** @scenario "getReactions filtered by source returns only that source's insights" */
    it("returns the first insight's reactions only", async () => {
      const { app, first, second } = await reacted();

      const reactions = await app.getReactions({
        projectId: PROJECT,
        insightIds: [first, second],
        source: sourceOf("m1"),
      });

      expect(reactions.map(({ insightId }) => insightId)).toEqual([first]);
    });
  });
});

describe("given a team insight in another project and a personal insight in this one", () => {
  describe("when InsightApi.getReactions is asked for both in this project", () => {
    it("leaves both out, as unknown ids", async () => {
      installed = await installInsight();
      const elsewhere = await fileTeam(installed, { projectId: OTHER_PROJECT });
      const personal = await installed.fileByRun({ ownerUserId: MEMBER_A });

      const reactions = await installed.app.getReactions({
        projectId: PROJECT,
        insightIds: [elsewhere, personal],
      });

      expect(reactions).toEqual([]);
    });
  });
});
