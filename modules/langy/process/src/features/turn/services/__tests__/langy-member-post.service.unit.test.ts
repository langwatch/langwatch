/**
 * A post made as the person who acted: who may write is asked live, gone is told from not found,
 * and a busy conversation queues the post only where team Langy and the member-post flag are on.
 * @vitest-environment node
 * @see modules/langy/specs/langy-post-as-member.feature
 */
import {
  type LangyStartConversationTurnInput,
  LangyTurnInProgressError,
} from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import type { LangyConversationOwnership } from "../../../../rules/langy-conversation-scope.rules.ts";
import {
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
} from "../../../../services/langy-team-read-gate.service.ts";
import { LANGY_MEMBER_POST_FLAG, LangyMemberPostService } from "../langy-member-post.service.ts";

const PROJECT_ID = "project-1";
const CONVERSATION_ID = "conversation-team";
const POSTER = { id: "user-member", name: "Sam", email: "sam@example.test" };

type StartedPost = LangyStartConversationTurnInput & { queueWhenBusy?: boolean };

function harness({
  ownership = "other_team",
  teamAnswer = LANGY_TEAM_READ.MEMBER,
  busy = false,
  memberPostReleased = true,
}: {
  ownership?: LangyConversationOwnership;
  /** The live membership answer; an Error stands for a check that failed. */
  teamAnswer?: LangyTeamReadAnswer | Error;
  /** A turn is running in the conversation. */
  busy?: boolean;
  /** `release_langy_member_post_enabled` answers on for this project. */
  memberPostReleased?: boolean;
} = {}) {
  const starts: StartedPost[] = [];
  const counted: string[] = [];
  const service = LangyMemberPostService.create({
    langy: {
      findOwnership: async () => ownership,
      startMemberPost: async (input) => {
        starts.push(input);
        if (busy && !input.queueWhenBusy) throw new LangyTurnInProgressError();
        return busy
          ? { conversationId: CONVERSATION_ID, turnId: "turn-post", queued: true }
          : { conversationId: CONVERSATION_ID, turnId: "turn-post" };
      },
    },
    teamGate: {
      ask: async () => {
        if (teamAnswer instanceof Error) throw teamAnswer;
        return teamAnswer;
      },
    },
    bounds: { assertTurnWithinBounds: async ({ projectId }) => void counted.push(projectId) },
    featureFlags: {
      isEnabled: async (key) => key === LANGY_MEMBER_POST_FLAG && memberPostReleased,
    },
  });
  const post = () =>
    service.post({
      projectId: PROJECT_ID,
      conversationId: CONVERSATION_ID,
      session: { user: POSTER },
      text: "Fix the broken graph",
      idempotencyKey: "insight-fix:insight-1:user-member",
    });
  return { post, starts, counted };
}

describe("LangyMemberPostService", () => {
  describe("given a current team member who did not start the team conversation", () => {
    /** @scenario "A team member's post starts a turn under their name" */
    it("starts a turn with the member as its author", async () => {
      const { post, starts } = harness();

      await expect(post()).resolves.toEqual({ status: "started", turnId: "turn-post" });
      expect(starts).toMatchObject([
        {
          projectId: PROJECT_ID,
          session: { user: POSTER },
          requestedConversationId: CONVERSATION_ID,
          idempotencyKey: "insight-fix:insight-1:user-member",
          messages: [{ role: "user", parts: [{ type: "text", text: "Fix the broken graph" }] }],
        },
      ]);
    });
  });

  describe("given the owner of a private conversation", () => {
    /** @scenario "The owner's post into their private conversation starts a turn" */
    it("starts a turn with the owner as its author", async () => {
      const { post, starts } = harness({ ownership: "owned" });

      await expect(post()).resolves.toEqual({ status: "started", turnId: "turn-post" });
      expect(starts).toMatchObject([{ session: { user: POSTER } }]);
    });
  });

  describe("given someone the membership check leaves off the team", () => {
    /** @scenario "A post from someone who is not a team member is refused" */
    it("refuses as a conversation that does not exist, starting nothing", async () => {
      const { post, starts, counted } = harness({ teamAnswer: LANGY_TEAM_READ.NOT_MEMBER });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(starts).toEqual([]);
      expect(counted).toEqual([]);
    });
  });

  describe("given team Langy is off", () => {
    /** @scenario "A post into a team conversation while team Langy is off is refused" */
    it("refuses a post into a team conversation as one that does not exist", async () => {
      const { post, starts } = harness({ teamAnswer: LANGY_TEAM_READ.NO_TEAM });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(starts).toEqual([]);
    });
  });

  describe("given the membership check fails", () => {
    /** @scenario "A post whose membership check fails is refused" */
    it("refuses as a conversation that does not exist", async () => {
      const { post, starts } = harness({ teamAnswer: new Error("authz unreachable") });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(starts).toEqual([]);
    });
  });

  describe("given another person's private conversation", () => {
    /** @scenario "A post into another person's private conversation is refused" */
    it("refuses as a conversation that does not exist", async () => {
      const { post, starts } = harness({ ownership: "other" });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(starts).toEqual([]);
    });
  });

  describe("given an archived conversation", () => {
    /** @scenario "A post into an archived conversation is refused as gone" */
    it("refuses as gone and starts no new conversation", async () => {
      const { post, starts } = harness({ ownership: "archived" });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_gone" });
      expect(starts).toEqual([]);
    });
  });

  describe("given a conversation id no conversation has", () => {
    /** @scenario "A post into a conversation that never existed is refused as gone" */
    it("refuses as gone and starts no new conversation", async () => {
      const { post, starts } = harness({ ownership: "missing" });

      await expect(post()).rejects.toMatchObject({ code: "langy_conversation_gone" });
      expect(starts).toEqual([]);
    });
  });

  describe("given a team conversation whose turn is running", () => {
    /** @scenario "A post while Langy is busy is queued" */
    it("asks for the post to queue, and answers queued", async () => {
      const { post, starts } = harness({ busy: true });

      await expect(post()).resolves.toEqual({ status: "queued", turnId: "turn-post" });
      expect(starts).toMatchObject([{ queueWhenBusy: true }]);
    });
  });

  describe("given a busy team conversation while the member-post flag is off", () => {
    /** @scenario "A post while Langy is busy is refused while the member-post flag is off" */
    it("refuses as busy and queues nothing", async () => {
      const { post, starts } = harness({ busy: true, memberPostReleased: false });

      await expect(post()).rejects.toMatchObject({ code: "langy_turn_in_progress" });
      expect(starts).toHaveLength(1);
      expect(starts[0]).not.toHaveProperty("queueWhenBusy");
    });
  });

  describe("given a busy private conversation where team Langy is off", () => {
    /** @scenario "Writing a queued post waits for team Langy's release" */
    it("refuses as busy and asks for no queue", async () => {
      const { post, starts } = harness({
        ownership: "owned",
        teamAnswer: LANGY_TEAM_READ.NO_TEAM,
        busy: true,
      });

      await expect(post()).rejects.toMatchObject({ code: "langy_turn_in_progress" });
      expect(starts[0]).not.toHaveProperty("queueWhenBusy");
    });
  });
});
