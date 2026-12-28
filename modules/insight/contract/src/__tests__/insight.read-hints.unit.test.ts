/**
 * The inbox follows its insights through read hints, not a poll: a renewal or a postponement
 * changes a row, so each must make the inbox read stale.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import { describe, expect, it } from "vitest";

import {
  INSIGHT_EVENT_TYPES,
  INSIGHT_REACTION_EVENT_TYPES,
  INSIGHT_READER_EVENT_TYPES,
} from "../insight.constants.ts";
import { insightTrpc } from "../insight.trpc.ts";

describe("given the inbox read's list of events that make it stale", () => {
  /** @scenario "A renewal refetches the person's inbox" */
  it("names the renewed, postponed and acted events beside filed, seen, archived and kept", () => {
    expect(insightTrpc.members.getAll.invalidatedBy).toEqual([
      INSIGHT_EVENT_TYPES.FILED,
      INSIGHT_EVENT_TYPES.RENEWED,
      INSIGHT_EVENT_TYPES.SEEN,
      INSIGHT_EVENT_TYPES.ARCHIVED,
      INSIGHT_EVENT_TYPES.KEPT,
      INSIGHT_EVENT_TYPES.POSTPONED,
      INSIGHT_EVENT_TYPES.ACTED,
    ]);
  });
});

describe("given the team's reactions read", () => {
  it("refetches on a filing, every member's own act and a press", () => {
    expect(insightTrpc.members.getReactions.invalidatedBy).toEqual(INSIGHT_REACTION_EVENT_TYPES);
    expect(INSIGHT_REACTION_EVENT_TYPES).toEqual([
      INSIGHT_EVENT_TYPES.FILED,
      INSIGHT_EVENT_TYPES.SEEN,
      INSIGHT_EVENT_TYPES.ARCHIVED,
      INSIGHT_EVENT_TYPES.KEPT,
      INSIGHT_EVENT_TYPES.POSTPONED,
      INSIGHT_EVENT_TYPES.ACTED,
    ]);
  });
});

describe("given the reader's own acts on an insight", () => {
  it("counts a postponement among them, beside seen, done and kept", () => {
    expect(INSIGHT_READER_EVENT_TYPES).toEqual([
      INSIGHT_EVENT_TYPES.SEEN,
      INSIGHT_EVENT_TYPES.ARCHIVED,
      INSIGHT_EVENT_TYPES.KEPT,
      INSIGHT_EVENT_TYPES.POSTPONED,
    ]);
  });
});
