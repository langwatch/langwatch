/**
 * A team conversation's live update reaches its team only, asked live per frame (ADR-232).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
import { LangyConversationUpdateStreamService } from "../langy-conversation-update-stream.service.ts";

const PROJECT_ID = "project_1";
const CHANNEL = "langy_conversation_updated";

function update(fields: { conversationId: string; ownerUserId: string; visibility: string }) {
  return {
    event: JSON.stringify({ event: CHANNEL, isShared: false, ...fields }),
    timestamp: 0,
  };
}

async function untilListening(fabric: EventEmitter, count: number): Promise<void> {
  while (fabric.listenerCount(CHANNEL) < count) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function setup({ released = true }: { released?: boolean } = {}) {
  const fabric = new EventEmitter();
  /** Who holds the team key right now: an administrator edits it mid-stream. */
  const team = new Set(["user_member"]);
  const asked: string[] = [];
  const service = LangyConversationUpdateStreamService.create({
    teamGate: LangyTeamReadGateService.create({
      release: { isTeamReleased: async () => released },
      projects: { getOrganizationId: async () => "organization_1" },
      members: {
        isTeamMember: async ({ userId }) => {
          asked.push(userId);
          return team.has(userId);
        },
      },
    }),
  });
  const stop = new AbortController();
  const watch = (userId: string) =>
    service
      .streamVisibleFrames({ emitter: fabric, projectId: PROJECT_ID, userId, signal: stop.signal })
      [Symbol.asyncIterator]();
  return { fabric, team, asked, stop, watch };
}

describe("given a team member and a member who is not on the team both watching", () => {
  describe("when Langy answers in a team conversation", () => {
    /** @scenario "Live updates of a team conversation reach team members only" */
    it("reaches the team member and nothing reaches the member off the team", async () => {
      const { fabric, stop, watch } = setup();
      const member = watch("user_member").next();
      const outsider = watch("user_outsider").next();
      await untilListening(fabric, 2);

      fabric.emit(
        CHANNEL,
        update({ conversationId: "conv_team", ownerUserId: "user_starter", visibility: "team" }),
      );

      await expect(member).resolves.toMatchObject({
        done: false,
        value: { event: expect.stringContaining("conv_team") },
      });
      stop.abort();
      await expect(outsider).resolves.toEqual({ done: true, value: undefined });
    });
  });

  describe("when the member is removed from the team mid-stream", () => {
    it("stops reaching them with the next update", async () => {
      const { fabric, team, stop, watch } = setup();
      const stream = watch("user_member");
      const first = stream.next();
      await untilListening(fabric, 1);
      const teamUpdate = update({
        conversationId: "conv_team",
        ownerUserId: "user_starter",
        visibility: "team",
      });

      fabric.emit(CHANNEL, teamUpdate);
      await expect(first).resolves.toMatchObject({ done: false });
      team.delete("user_member");
      const second = stream.next();
      fabric.emit(CHANNEL, teamUpdate);
      await new Promise((resolve) => setImmediate(resolve));
      stop.abort();

      await expect(second).resolves.toEqual({ done: true, value: undefined });
    });
  });

  describe("when a private conversation is updated", () => {
    it("reaches its owner without asking anyone's membership", async () => {
      const { fabric, asked, stop, watch } = setup();
      const owner = watch("user_member").next();
      await untilListening(fabric, 1);

      fabric.emit(
        CHANNEL,
        update({
          conversationId: "conv_private",
          ownerUserId: "user_member",
          visibility: "private",
        }),
      );

      await expect(owner).resolves.toMatchObject({ done: false });
      expect(asked).toEqual([]);
      stop.abort();
    });
  });

  describe("when team Langy is not released for the organisation", () => {
    it("drops a team conversation's update without asking membership", async () => {
      const { fabric, asked, stop, watch } = setup({ released: false });
      const member = watch("user_member").next();
      await untilListening(fabric, 1);

      fabric.emit(
        CHANNEL,
        update({ conversationId: "conv_team", ownerUserId: "user_member", visibility: "team" }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      stop.abort();

      await expect(member).resolves.toEqual({ done: true, value: undefined });
      expect(asked).toEqual([]);
    });
  });
});
