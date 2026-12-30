import {
  canUserSeeLangyConversationUpdate,
  isLangyConversationUpdateVisibleToUser,
  isTeamLangyConversationUpdate,
} from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

/** Build a raw freshness broadcast payload string as the subscriber emits it. */
function makePayload(fields: {
  ownerUserId?: unknown;
  isShared?: unknown;
  visibility?: unknown;
  conversationId?: string;
}): string {
  return JSON.stringify({
    event: "langy_conversation_updated",
    conversationId: fields.conversationId ?? "conv-1",
    status: "running",
    messageCount: 3,
    lastActivityAtMs: 1_700_000_000_000,
    isRunning: true,
    ownerUserId: fields.ownerUserId,
    isShared: fields.isShared,
    visibility: fields.visibility,
  });
}

describe("langy conversation update visibility gate", () => {
  describe("given a private conversation (not shared)", () => {
    describe("when the subscribing user is the owner", () => {
      it("allows the signal through", () => {
        const payload = makePayload({
          ownerUserId: "user-owner",
          isShared: false,
        });
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: payload,
            userId: "user-owner",
            isTeamMember: false,
          }),
        ).toBe(true);
      });
    });

    describe("when the subscribing user is NOT the owner", () => {
      /** @scenario A private conversation's updates stay with its owner */
      it("refuses the signal", () => {
        const payload = makePayload({
          ownerUserId: "user-owner",
          isShared: false,
        });
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: payload,
            userId: "user-intruder",
            isTeamMember: false,
          }),
        ).toBe(false);
      });
    });
  });

  describe("given a shared conversation", () => {
    describe("when the subscribing user is a non-owner project member", () => {
      /** @scenario A shared conversation updates every member watching it */
      it("allows the signal through (shared with the project)", () => {
        const payload = makePayload({
          ownerUserId: "user-owner",
          isShared: true,
        });
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: payload,
            userId: "user-recipient",
            isTeamMember: false,
          }),
        ).toBe(true);
      });
    });
  });

  describe("given a team conversation (ADR-232)", () => {
    const team = makePayload({ ownerUserId: "user-owner", isShared: false, visibility: "team" });

    it("is recognised as a team update, so the caller asks membership", () => {
      expect(isTeamLangyConversationUpdate(team)).toBe(true);
      expect(isTeamLangyConversationUpdate(makePayload({ ownerUserId: "user-owner" }))).toBe(false);
      expect(isTeamLangyConversationUpdate("not-json{")).toBe(false);
    });

    it("reaches a team member who did not start it", () => {
      expect(
        isLangyConversationUpdateVisibleToUser({
          eventPayload: team,
          userId: "user-teammate",
          isTeamMember: true,
        }),
      ).toBe(true);
    });

    it("reaches nobody off the team, its starter included once they left", () => {
      for (const userId of ["user-outsider", "user-owner"]) {
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: team,
            userId,
            isTeamMember: false,
          }),
        ).toBe(false);
      }
    });

    it("is not widened by a shared flag", () => {
      expect(
        canUserSeeLangyConversationUpdate({
          ownerUserId: "user-owner",
          isShared: true,
          visibility: "team",
          userId: "user-outsider",
          isTeamMember: false,
        }),
      ).toBe(false);
    });
  });

  describe("given a malformed or under-specified payload", () => {
    describe("when the payload is not valid JSON", () => {
      it("fails closed and refuses", () => {
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: "not-json{",
            userId: "user-1",
            isTeamMember: false,
          }),
        ).toBe(false);
      });
    });

    describe("when the payload is not a string", () => {
      it("fails closed and refuses", () => {
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: { ownerUserId: "user-1" },
            userId: "user-1",
            isTeamMember: false,
          }),
        ).toBe(false);
      });
    });

    describe("when the owner identity is missing and it is not shared", () => {
      it("fails closed and refuses", () => {
        const payload = makePayload({
          ownerUserId: undefined,
          isShared: false,
        });
        expect(
          isLangyConversationUpdateVisibleToUser({
            eventPayload: payload,
            userId: "user-1",
            isTeamMember: false,
          }),
        ).toBe(false);
      });
    });
  });

  describe("when checking canUserSeeLangyConversationUpdate's parsed predicate", () => {
    describe("when owner matches", () => {
      it("allows", () => {
        expect(
          canUserSeeLangyConversationUpdate({
            ownerUserId: "u1",
            isShared: false,
            userId: "u1",
            isTeamMember: false,
          }),
        ).toBe(true);
      });
    });

    describe("when owner differs and not shared", () => {
      it("refuses", () => {
        expect(
          canUserSeeLangyConversationUpdate({
            ownerUserId: "u1",
            isShared: false,
            userId: "u2",
            isTeamMember: false,
          }),
        ).toBe(false);
      });
    });
  });
});
