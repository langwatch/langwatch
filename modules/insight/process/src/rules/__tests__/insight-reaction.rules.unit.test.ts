/**
 * @vitest-environment node
 * How one member's state on a team insight reads as their reaction: opened, the last of kept,
 * done and postponed, and their last press or comment.
 * @see modules/insight/adrs/006-team-feed.md decision 14
 */
import { describe, expect, it } from "vitest";

import type { InsightReaderState } from "../../eventing/insight-reader.projection.ts";
import { insightReactionOf } from "../insight-reaction.rules.ts";

const AT = Date.UTC(2026, 11, 19, 9);

const member = (state: Partial<InsightReaderState> = {}) => ({
  userId: "user-a",
  seenAt: null,
  archivedAt: null,
  keptAt: null,
  postponedUntil: null,
  postponedAt: null,
  actedAt: null,
  actionKind: null,
  actionId: null,
  ...state,
});

describe("insightReactionOf", () => {
  describe("given a member who opened the insight and did nothing else", () => {
    it("reads opened at when they saw it, and no reaction or act", () => {
      expect(insightReactionOf(member({ seenAt: AT }))).toEqual({
        userId: "user-a",
        openedAt: AT,
        reaction: null,
        reactedAt: null,
        postponedUntil: null,
        actedAt: null,
        actionKind: null,
        actionId: null,
      });
    });
  });

  describe("given a member who kept it, then marked it done", () => {
    it("reads done, when they marked it", () => {
      expect(insightReactionOf(member({ keptAt: AT, archivedAt: AT + 1 }))).toMatchObject({
        reaction: "done",
        reactedAt: AT + 1,
      });
    });
  });

  describe("given a member who marked it done, then postponed it", () => {
    it("reads postponed, with when and until when", () => {
      const until = AT + 3 * 86_400_000;

      expect(
        insightReactionOf(member({ archivedAt: AT, postponedAt: AT + 1, postponedUntil: until })),
      ).toMatchObject({ reaction: "postponed", reactedAt: AT + 1, postponedUntil: until });
    });
  });

  describe("given a member who postponed it, then marked it done", () => {
    it("reads done, and no postponement", () => {
      expect(
        insightReactionOf(
          member({ postponedAt: AT, postponedUntil: AT + 86_400_000, archivedAt: AT + 1 }),
        ),
      ).toMatchObject({ reaction: "done", reactedAt: AT + 1, postponedUntil: null });
    });
  });

  describe("given a member who pressed an action", () => {
    it("passes their act through as it was folded", () => {
      expect(
        insightReactionOf(member({ actedAt: AT, actionKind: "action", actionId: "a_0123456789" })),
      ).toMatchObject({ actedAt: AT, actionKind: "action", actionId: "a_0123456789" });
    });
  });
});
