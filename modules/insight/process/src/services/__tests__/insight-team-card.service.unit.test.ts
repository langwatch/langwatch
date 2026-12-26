/**
 * @vitest-environment node
 * A press or comment on a team card: posted as the member into the team's conversation and
 * recorded as their act once per click, refused while no team turn answers it.
 * @see modules/insight/specs/insight-team-feed.feature
 */
import { afterEach, describe, expect, it } from "vitest";

import { MemoryInsightCardPostChannel } from "../../channels/memory/memory.insight-card-post.channel.ts";
import {
  closeWorlds,
  FIX_IT,
  MEMBER_A,
  MEMBER_B,
  NOT_NEEDED,
  OWNER,
  PROJECT,
  TEAM_CONVERSATION,
  world,
} from "./insight-action.fixture.ts";

afterEach(closeWorlds);

const clickerOf = (userId: string) => ({ userId, name: userId, email: `${userId}@example.com` });

const press = ({
  insightId,
  userId,
  clickId,
  actionId = FIX_IT.id,
}: {
  insightId: string;
  userId: string;
  clickId: string;
  actionId?: string;
}) => ({ projectId: PROJECT, insightId, actionId, clickId, userId, clicker: clickerOf(userId) });

const comment = ({
  insightId,
  userId,
  clickId,
}: {
  insightId: string;
  userId: string;
  clickId: string;
}) => ({
  projectId: PROJECT,
  insightId,
  clickId,
  text: "Looking into it",
  userId,
  clicker: clickerOf(userId),
});

/** Langy's twin with the team turn on, as it will be once Langy's team-actor turn lands. */
function teamTurnOn(): MemoryInsightCardPostChannel {
  const langy = MemoryInsightCardPostChannel.create();
  langy.setTeamTurnAvailable({ available: true });
  return langy;
}

describe("given a team insight with the action Fix it, and the team turn on", () => {
  describe("when member A presses Fix it", () => {
    /** @scenario "Pressing an action on a team card records acted for that member" */
    it("posts the prompt as member A into the team's conversation and records their act", async () => {
      const langy = teamTurnOn();
      const { actions, fileTeam, actedOf } = world({ langy });
      const insightId = await fileTeam();

      await expect(
        actions.run(press({ insightId, userId: MEMBER_A, clickId: "click-0001" })),
      ).resolves.toMatchObject({ outcome: "sent", conversationId: TEAM_CONVERSATION });

      expect(langy.posts).toHaveLength(1);
      expect(langy.posts[0]).toMatchObject({
        conversationId: TEAM_CONVERSATION,
        session: { user: { id: MEMBER_A } },
      });
      expect(langy.posts[0]?.text).toContain(FIX_IT.prompt);
      expect(await actedOf(insightId)).toEqual([
        { insightId, userId: MEMBER_A, actionId: FIX_IT.id, kind: "action", clickId: "click-0001" },
      ]);
      expect((await actedOf(insightId)).some((acted) => acted.userId === MEMBER_B)).toBe(false);
    });
  });

  describe("when member A's press is retried with the same click id", () => {
    it("answers the first receipt and records the act once", async () => {
      const langy = teamTurnOn();
      const { actions, fileTeam, actedOf } = world({ langy });
      const insightId = await fileTeam();
      const click = press({ insightId, userId: MEMBER_A, clickId: "click-0001" });

      const first = await actions.run(click);
      const retried = await actions.run(click);

      expect(retried).toEqual(first);
      expect(langy.posts).toHaveLength(1);
      expect(await actedOf(insightId)).toHaveLength(1);
    });
  });

  describe("when member B sends a comment, twice with one click id", () => {
    /** @scenario "Sending a comment on a team card records acted for that member" */
    it("posts it as member B into the team's conversation and records one comment act", async () => {
      const langy = teamTurnOn();
      const { actions, fileTeam, actedOf } = world({ langy });
      const insightId = await fileTeam();
      const sent = comment({ insightId, userId: MEMBER_B, clickId: "comment-0001" });

      await actions.comment(sent);
      await actions.comment(sent);

      expect(langy.posts).toHaveLength(1);
      expect(langy.posts[0]).toMatchObject({
        conversationId: TEAM_CONVERSATION,
        session: { user: { id: MEMBER_B } },
      });
      expect(langy.posts[0]?.text).toContain("Looking into it");
      expect(await actedOf(insightId)).toEqual([
        { insightId, userId: MEMBER_B, actionId: null, kind: "comment", clickId: "comment-0001" },
      ]);
    });
  });
});

describe("given a team insight while the team turn is unavailable", () => {
  describe("when a member presses Fix it or sends a comment", () => {
    it("refuses each with insight_team_turn_unavailable, posting and recording nothing", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, fileTeam, actedOf } = world({ langy });
      const insightId = await fileTeam();

      await expect(
        actions.run(press({ insightId, userId: MEMBER_A, clickId: "click-0001" })),
      ).rejects.toMatchObject({ code: "insight_team_turn_unavailable", httpStatus: 403 });
      await expect(
        actions.comment(comment({ insightId, userId: MEMBER_B, clickId: "comment-0001" })),
      ).rejects.toMatchObject({ code: "insight_team_turn_unavailable" });

      expect(langy.posts).toEqual([]);
      expect(await actedOf(insightId)).toEqual([]);
    });
  });

  describe("when members press Not needed, mark it done and postpone it", () => {
    it("lets each of them, for themselves alone", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, inbox, fileTeam, actedOf } = world({ langy });
      const insightId = await fileTeam();

      await expect(
        actions.run(
          press({ insightId, userId: MEMBER_A, clickId: "click-0001", actionId: NOT_NEEDED.id }),
        ),
      ).resolves.toEqual({ outcome: "dismissed" });
      await inbox.postpone({ projectId: PROJECT, insightId, userId: MEMBER_B, days: 3 });

      const [forA] = await inbox.findTeamForReader({ projectId: PROJECT, userId: MEMBER_A });
      const [forB] = await inbox.findTeamForReader({ projectId: PROJECT, userId: MEMBER_B });
      expect(forA).toMatchObject({ id: insightId, archivedAt: expect.any(Number) });
      expect(forB).toMatchObject({ archivedAt: null, postponedUntil: expect.any(Number) });
      expect(langy.posts).toEqual([]);
      expect(await actedOf(insightId)).toEqual([]);
    });
  });
});

describe("given a personal insight while the team turn is unavailable", () => {
  describe("when its owner presses Fix it", () => {
    it("posts as before and records no act", async () => {
      const langy = MemoryInsightCardPostChannel.create();
      const { actions, file, actedOf } = world({ langy });
      const insightId = await file();

      await expect(
        actions.run(press({ insightId, userId: OWNER, clickId: "click-0001" })),
      ).resolves.toMatchObject({ outcome: "sent" });

      expect(langy.posts).toHaveLength(1);
      expect(await actedOf(insightId)).toEqual([]);
    });
  });
});
