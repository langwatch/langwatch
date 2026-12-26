/**
 * The folder rules the page, the bell and the sidebar count share, derived per reader on read.
 * @see modules/insight/specs/insight-inbox.feature
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { describe, expect, it } from "vitest";

import { deriveInsightInbox, INSIGHT_FOLDERS, type InsightFolder } from "../insight-inbox.ts";
import type { InsightEntry } from "../insight.ts";

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 9, 9, 7);

function daysAgo(days: number): number {
  return NOW - days * DAY_MS;
}

/** An unseen insight filed today that stays true for 7 days; a test overrides what it is about. */
function entry(overrides: Partial<InsightEntry> = {}): InsightEntry {
  return {
    id: "insight-1",
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight.",
    tone: "bad",
    topic: null,
    validDays: 7,
    lwql: null,
    replay: null,
    source: null,
    turnSource: null,
    board: null,
    filedVia: "chat",
    audience: "person",
    ownerUserId: "user-filer",
    filedByUserId: "user-filer",
    findingKey: null,
    actions: [],
    draft: null,
    filedAt: NOW,
    renewedAt: null,
    seenAt: null,
    archivedAt: null,
    keptAt: null,
    postponedUntil: null,
    ...overrides,
  };
}

/** Every folder the reader finds the insight in when they open Insights. */
function foldersHolding(insight: InsightEntry, now = NOW, actionsOn = true): InsightFolder[] {
  const inbox = deriveInsightInbox({ entries: [insight], now, actionsOn });
  return INSIGHT_FOLDERS.filter((folder) => inbox[folder].some((shown) => shown.id === insight.id));
}

describe("given an insight that stays true for 7 days", () => {
  describe("when the reader opens Insights 2 days after it was filed", () => {
    /** @scenario "A fresh insight is in the inbox" */
    it("is in the Inbox folder", () => {
      expect(foldersHolding(entry({ filedAt: daysAgo(2) }))).toEqual(["inbox"]);
    });
  });

  describe("when the reader opens Insights 8 days after it was filed", () => {
    /** @scenario "An insight past its validity is stale" */
    it("is in the Stale folder", () => {
      expect(foldersHolding(entry({ filedAt: daysAgo(8) }))).toEqual(["stale"]);
    });

    /** @scenario "A kept insight stays in the inbox after its validity ends" */
    it("is in the Inbox folder once the reader kept it", () => {
      expect(foldersHolding(entry({ filedAt: daysAgo(8), keptAt: daysAgo(1) }))).toEqual(["inbox"]);
    });
  });
});

describe("given an insight the reader marked done", () => {
  describe("when the reader opens Insights", () => {
    /** @scenario "A done insight is archived" */
    it("is in the Archived folder", () => {
      expect(foldersHolding(entry({ archivedAt: daysAgo(1) }))).toEqual(["archived"]);
    });
  });
});

describe("given 3 unseen insights in the inbox and 1 unseen stale insight", () => {
  describe("when the badge is derived", () => {
    /** @scenario "The badge counts unseen insights in the inbox only" */
    it("counts 3", () => {
      const entries = [
        entry({ id: "insight-1" }),
        entry({ id: "insight-2" }),
        entry({ id: "insight-3" }),
        entry({ id: "insight-stale", filedAt: daysAgo(8) }),
      ];

      const inbox = deriveInsightInbox({ entries, now: NOW });

      expect(inbox.stale.map((shown) => shown.id)).toEqual(["insight-stale"]);
      expect(inbox.count).toBe(3);
    });
  });
});

describe("given an insight the reader postponed for 3 days", () => {
  const postponed = entry({ postponedUntil: NOW + 3 * DAY_MS });

  describe("when the reader opens Insights before the 3 days are up", () => {
    /** @scenario "Postponing hides the insight until its date" */
    it("is in the Postponed folder and not counted as unread, and back in the Inbox after", () => {
      const before = deriveInsightInbox({ entries: [postponed], now: NOW + DAY_MS });

      expect(foldersHolding(postponed, NOW + DAY_MS)).toEqual(["postponed"]);
      expect({ count: before.count, unseen: before.unseen }).toEqual({ count: 0, unseen: [] });
      expect(foldersHolding(postponed, NOW + 3 * DAY_MS)).toEqual(["inbox"]);
      expect(deriveInsightInbox({ entries: [postponed], now: NOW + 3 * DAY_MS }).count).toBe(1);
    });
  });

  describe("when the reader had kept it as still relevant before postponing it", () => {
    it("is in the Postponed folder until the date", () => {
      expect(foldersHolding({ ...postponed, keptAt: daysAgo(1) })).toEqual(["postponed"]);
    });
  });

  describe("when the reader marked it done", () => {
    it("is in the Archived folder", () => {
      expect(foldersHolding({ ...postponed, archivedAt: NOW })).toEqual(["archived"]);
    });
  });

  describe("when the actions flag is off", () => {
    /** @scenario "With the actions flag off, a postponed card shows where it always did" */
    it("is in the Inbox folder and counted as unread", () => {
      const flagOff = { now: NOW + DAY_MS, actionsOn: false };
      const inbox = deriveInsightInbox({ entries: [postponed], ...flagOff });

      expect(foldersHolding(postponed, flagOff.now, flagOff.actionsOn)).toEqual(["inbox"]);
      expect({ count: inbox.count, unseen: inbox.unseen }).toEqual({
        count: 1,
        unseen: [postponed],
      });
    });
  });

  describe("when its validity ended while it was postponed", () => {
    /** @scenario "An insight that expires while it is postponed comes back to the Inbox" */
    it("is in the Inbox folder once the date has passed", () => {
      const twoDaysLeft = { ...postponed, filedAt: daysAgo(5) };

      expect(foldersHolding(twoDaysLeft, NOW + DAY_MS)).toEqual(["postponed"]);
      expect(foldersHolding(twoDaysLeft, NOW + 3 * DAY_MS)).toEqual(["inbox"]);
    });
  });

  describe("when it was stale already", () => {
    /** @scenario "A stale insight that is postponed comes back to the Inbox" */
    it("is in the Postponed folder until the date, then in the Inbox folder", () => {
      const stale = entry({ filedAt: daysAgo(10) });
      const postponedFromStale = { ...stale, postponedUntil: postponed.postponedUntil };

      expect(foldersHolding(stale)).toEqual(["stale"]);
      expect(foldersHolding(postponedFromStale)).toEqual(["postponed"]);
      expect(foldersHolding(postponedFromStale, NOW + 3 * DAY_MS)).toEqual(["inbox"]);
    });
  });
});

describe("given an insight that stays true for 7 days, postponed for 7 days on the day it was filed", () => {
  describe("when the 7 days are up", () => {
    /** @scenario "An insight valid for 7 days and postponed for 7 days comes back to the Inbox" */
    it("is in the Inbox folder", () => {
      const weekAway = entry({ postponedUntil: NOW + 7 * DAY_MS });

      expect(foldersHolding(weekAway, NOW + 7 * DAY_MS)).toEqual(["inbox"]);
    });
  });
});

describe("given an insight back from its postponement and past its validity", () => {
  const returned = entry({ filedAt: daysAgo(10), postponedUntil: daysAgo(1) });

  describe("when the reader leaves it, marks it done or postpones it again", () => {
    /** @scenario "A returned insight stays in the Inbox until it is done or postponed again" */
    it("stays in the Inbox folder until it is done or postponed again", () => {
      const later = NOW + 60 * DAY_MS;
      const postponedAgain = { ...returned, postponedUntil: later + DAY_MS };

      expect(foldersHolding(returned, later)).toEqual(["inbox"]);
      expect(foldersHolding({ ...returned, archivedAt: later }, later)).toEqual(["archived"]);
      expect(foldersHolding(postponedAgain, later)).toEqual(["postponed"]);
      expect(foldersHolding(postponedAgain, later + DAY_MS)).toEqual(["inbox"]);
    });
  });

  describe("when the actions flag is off", () => {
    /** @scenario "With the actions flag off, an expired insight is stale though it was postponed" */
    it("is in the Stale folder", () => {
      expect(foldersHolding(returned, NOW, false)).toEqual(["stale"]);
    });
  });
});
