/**
 * @vitest-environment jsdom
 * The inbox read over the real tRPC hooks: where a postponed insight lands with the actions flag
 * off and on, as the page, the bell and the sidebar count all read it.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import type { InsightEntry, InsightInbox } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  flushReads,
  insightEntry,
  renderWithInsightHost,
  StubInsightHost,
} from "../../testing.tsx";
import { type InsightInboxReading, useInsightInbox } from "../use-insight-inbox.ts";

const DAY_MS = 86_400_000;

function InboxReader({ onRead }: { onRead: (reading: InsightInboxReading) => void }) {
  onRead(useInsightInbox());
  return null;
}

async function inboxRead({
  entry,
  actionsEnabled,
}: {
  entry: InsightEntry;
  actionsEnabled: boolean;
}): Promise<InsightInbox> {
  const readings: InsightInboxReading[] = [];
  renderWithInsightHost({
    element: <InboxReader onRead={(reading) => void readings.push(reading)} />,
    answer: () => Promise.resolve([entry]),
    host: new StubInsightHost({ actionsEnabled }),
  });
  await flushReads();
  const inbox = readings.at(-1)?.inbox;
  if (!inbox) throw new Error("the inbox never read");
  return inbox;
}

afterEach(cleanup);

describe("given an insight the owner postponed until 3 days from now", () => {
  let postponed: InsightEntry;

  beforeEach(() => {
    postponed = insightEntry({ postponedUntil: nowInstant().epochMilliseconds + 3 * DAY_MS });
  });

  describe("when the owner opens their insights with the actions flag off", () => {
    let inbox: InsightInbox;

    beforeEach(async () => {
      inbox = await inboxRead({ entry: postponed, actionsEnabled: false });
    });

    /** @scenario "With the actions flag off, a postponed card shows where it always did" */
    it("is in the Inbox and counted as unread, and the Postponed folder is empty", () => {
      expect(inbox.inbox).toEqual([postponed]);
      expect(inbox.postponed).toEqual([]);
      expect({ count: inbox.count, unseen: inbox.unseen }).toEqual({
        count: 1,
        unseen: [postponed],
      });
    });
  });

  describe("when the owner opens their insights with the actions flag on", () => {
    let inbox: InsightInbox;

    beforeEach(async () => {
      inbox = await inboxRead({ entry: postponed, actionsEnabled: true });
    });

    it("is in the Postponed folder, not the Inbox, and not counted as unread", () => {
      expect(inbox.postponed).toEqual([postponed]);
      expect(inbox.inbox).toEqual([]);
      expect({ count: inbox.count, unseen: inbox.unseen }).toEqual({ count: 0, unseen: [] });
    });
  });
});
