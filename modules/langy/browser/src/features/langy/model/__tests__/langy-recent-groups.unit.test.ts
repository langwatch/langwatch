import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import {
  type RecentChat,
  type RecentChatDay,
  type RecentChatGroup,
  recentChatDayFor,
  recentChatRows,
  recentChatsFrom,
  recentChatsSplit,
} from "../langy-recent-groups.ts";

/**
 * @see specs/langy/team-conversation.feature
 */
function chat(value: string, group: RecentChatGroup, day: RecentChatDay): RecentChat {
  return {
    value,
    title: value,
    untitled: false,
    searchText: value,
    lastActivityAtMs: 1,
    dateLabel: day,
    day,
    messageCount: 1,
    group,
    isSchedule: false,
    isClosed: false,
  };
}

function rowShape(row: ReturnType<typeof recentChatRows>[number]): string {
  if (row.kind === "group") return `group:${row.group}`;
  if (row.kind === "day") return `day:${row.day}`;
  return row.key;
}

const shape = (rows: ReturnType<typeof recentChatRows>) => rows.map(rowShape);

describe("recentChatRows", () => {
  it("puts Team before Private and restarts the date headings in each group", () => {
    const rows = recentChatRows({
      chats: [
        chat("p1", "private", "Today"),
        chat("t1", "team", "Today"),
        chat("t2", "team", "Older"),
        chat("p2", "private", "Older"),
      ],
      split: true,
    });

    expect(shape(rows)).toEqual([
      "group:team",
      "day:Today",
      "t1",
      "day:Older",
      "t2",
      "group:private",
      "day:Today",
      "p1",
      "day:Older",
      "p2",
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("keys each day heading apart even when the same day's run comes back", () => {
    const rows = recentChatRows({
      chats: [
        chat("a", "private", "Today"),
        chat("b", "private", "Older"),
        chat("c", "private", "Today"),
      ],
      split: false,
    });

    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("keeps the Private heading when a split list holds only private chats", () => {
    expect(
      shape(recentChatRows({ chats: [chat("p1", "private", "Yesterday")], split: true })),
    ).toEqual(["group:private", "day:Yesterday", "p1"]);
  });

  it("has date headings alone when the list is not split", () => {
    const chats = [chat("t1", "team", "Today"), chat("p1", "private", "Yesterday")];
    expect(shape(recentChatRows({ chats, split: false }))).toEqual([
      "day:Today",
      "t1",
      "day:Yesterday",
      "p1",
    ]);
  });

  it("leaves the date to the heading for Today and Yesterday only", () => {
    const rows = recentChatRows({
      chats: [chat("a", "private", "Today"), chat("b", "private", "This week")],
      split: false,
    });
    const showDate = rows.flatMap((row) => (row.kind === "chat" ? [row.showDate] : []));
    expect(showDate).toEqual([false, true]);
  });
});

describe("recentChatsSplit", () => {
  const privateOnly = [chat("p1", "private", "Today")];
  const withTeam = [chat("t1", "team", "Today"), ...privateOnly];
  const withClosed = [{ ...chat("t1", "team", "Today"), isClosed: true }, ...privateOnly];

  it("splits for a team member once the server has answered", () => {
    expect(recentChatsSplit({ canTeam: true, isSettled: true, chats: privateOnly })).toBe(true);
  });

  it("splits for a former member only when a closed team chat is loaded", () => {
    expect(recentChatsSplit({ canTeam: false, isSettled: true, chats: withClosed })).toBe(true);
    expect(recentChatsSplit({ canTeam: false, isSettled: true, chats: withTeam })).toBe(false);
  });

  it("never splits before the server answers", () => {
    expect(recentChatsSplit({ canTeam: false, isSettled: false, chats: withClosed })).toBe(false);
    expect(recentChatsSplit({ canTeam: false, isSettled: false, chats: withTeam })).toBe(false);
  });
});

const NOW_MS = new Date(2026, 11, 11, 12).getTime();
const daysAgo = (days: number) => new Date(2026, 11, 11 - days, 9).getTime();

describe("recentChatDayFor", () => {
  it("buckets by calendar day", () => {
    const dayOf = (timestampMs: number) => recentChatDayFor({ timestampMs, nowMs: NOW_MS });
    expect(dayOf(daysAgo(0))).toBe("Today");
    expect(dayOf(daysAgo(1))).toBe("Yesterday");
    expect(dayOf(daysAgo(3))).toBe("This week");
    expect(dayOf(daysAgo(10))).toBe("Older");
    // No recorded activity reads as the oldest bucket, never as today.
    expect(dayOf(0)).toBe("Older");
  });
});

describe("recentChatsFrom", () => {
  const conversation = (
    overrides: Partial<LangyConversationListItemDto>,
  ): LangyConversationListItemDto => ({
    id: "c1",
    title: "Refunds",
    isShared: false,
    isOwn: true,
    visibility: "private",
    access: "open",
    origin: "interactive",
    messageCount: 2,
    lastActivityAtMs: daysAgo(1),
    ...overrides,
  });

  it("dates each chat against the now it is given, not the clock", () => {
    const [chat] = recentChatsFrom({ conversations: [conversation({})], nowMs: NOW_MS });

    expect(chat?.day).toBe("Yesterday");
    expect(chat?.dateLabel).toBe("Yesterday");
  });

  it("marks a schedule's chat, a closed team chat and its group from the list row", () => {
    const [chat] = recentChatsFrom({
      conversations: [conversation({ visibility: "team", access: "closed", origin: "run" })],
      nowMs: NOW_MS,
    });

    expect(chat).toMatchObject({ group: "team", isClosed: true, isSchedule: true });
  });

  it("names an untitled chat and says it is a stand-in", () => {
    const [chat] = recentChatsFrom({
      conversations: [conversation({ title: "  " })],
      nowMs: NOW_MS,
    });

    expect(chat).toMatchObject({ title: "Untitled chat", untitled: true });
  });
});
