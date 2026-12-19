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
    it("is in the Stale folder once the date has passed", () => {
      const shortLived = { ...postponed, validDays: 2 };

      expect(foldersHolding(shortLived, NOW + DAY_MS)).toEqual(["postponed"]);
      expect(foldersHolding(shortLived, NOW + 3 * DAY_MS)).toEqual(["stale"]);
    });
  });
});
