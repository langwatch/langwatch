/**
 * What a team filing, its turn source and a member's press carry in the stored events.
 * @see modules/insight/specs/insight-team-feed.feature
 */

import { describe, expect, it } from "vitest";

import { insightActedEventDataSchema, insightFiledEventDataSchema } from "../insight.events.ts";
import { insightTurnSourceSchema } from "../insight.ts";

/** An lw.insight.filed payload as stored before the team feed: no audience, no turn source. */
const STORED_FILING = {
  insightId: "insight-1",
  title: "Checkout errors doubled",
  body: "Checkout errors doubled overnight.",
  tone: "bad",
  topic: null,
  validDays: 7,
  lwql: null,
  source: null,
  ownerUserId: "user-a",
  filedByUserId: "user-a",
};

const SOURCE = {
  kind: "evaluation_investigation",
  ref: { monitorId: "m1", idempotencyKey: "k1" },
} as const;

const TEAM_FILING = {
  ...STORED_FILING,
  ownerUserId: null,
  filedByUserId: null,
  audience: "team",
  turnSource: SOURCE,
};

describe("given an lw.insight.filed event stored before the team feed", () => {
  /** @scenario "A filed event stored before the team feed reads as a personal filing" */
  it("reads its audience as person, its owner unchanged and its turn source as none", () => {
    const data = insightFiledEventDataSchema.parse(STORED_FILING);

    expect({
      audience: data.audience,
      ownerUserId: data.ownerUserId,
      turnSource: data.turnSource,
    }).toEqual({ audience: "person", ownerUserId: "user-a", turnSource: null });
  });
});

describe("given a team filing with a turn source", () => {
  /** @scenario "A turn source keeps its kind and ref through a filed event" */
  it("reads back the same audience, kind and ref after a round trip through storage", () => {
    const first = insightFiledEventDataSchema.parse(TEAM_FILING);
    const again = insightFiledEventDataSchema.parse(JSON.parse(JSON.stringify(first)));

    expect({ audience: again.audience, turnSource: again.turnSource }).toEqual({
      audience: "team",
      turnSource: SOURCE,
    });
  });

  /** @scenario "A turn source of an unknown kind is refused" */
  it("refuses a kind it does not know, alone and on a filed event", () => {
    const unknown = { kind: "chat_turn", ref: SOURCE.ref };

    expect(insightTurnSourceSchema.validate(unknown)).toBe(false);
    expect(insightFiledEventDataSchema.validate({ ...TEAM_FILING, turnSource: unknown })).toBe(
      false,
    );
  });

  it("refuses a ref with a key its kind does not name, so two sources never read as one", () => {
    const widened = { ...SOURCE, ref: { ...SOURCE.ref, attempt: "2" } };

    expect(insightTurnSourceSchema.validate(widened)).toBe(false);
  });

  it("refuses a ref missing one of its kind's keys", () => {
    const partial = { kind: SOURCE.kind, ref: { monitorId: "m1" } };

    expect(insightTurnSourceSchema.validate(partial)).toBe(false);
  });

  it("refuses an audience it does not know", () => {
    expect(insightFiledEventDataSchema.validate({ ...TEAM_FILING, audience: "org" })).toBe(false);
  });
});

describe("given a member's press or comment on a team card", () => {
  const ACTED = { insightId: "insight-1", userId: "user-a", clickId: "click-0001" };

  /** @scenario "An acted event names the action for a press and none for a comment" */
  it("reads a press with its action id and a comment with none", () => {
    const press = { ...ACTED, actionId: "a_0123456789", kind: "action" };
    const comment = { ...ACTED, actionId: null, kind: "comment" };

    expect(insightActedEventDataSchema.parse(press)).toEqual(press);
    expect(insightActedEventDataSchema.parse(comment)).toEqual(comment);
  });

  /** @scenario "An acted event names the action for a press and none for a comment" */
  it("refuses a press that names no action and a comment that names one", () => {
    const pressWithout = { ...ACTED, actionId: null, kind: "action" };
    const commentWith = { ...ACTED, actionId: "a_0123456789", kind: "comment" };

    for (const acted of [pressWithout, commentWith]) {
      const result = insightActedEventDataSchema.safeParse(acted);

      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([["actionId"]]);
    }
  });
});
