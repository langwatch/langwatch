import { describe, expect, it } from "vitest";

import {
  type RecentChat,
  type RecentChatDay,
  type RecentChatGroup,
  recentChatDayFor,
  recentChatRows,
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

describe("recentChatDayFor", () => {
  it("buckets by calendar day", () => {
    const now = new Date(2026, 11, 11, 12).getTime();
    const daysAgo = (days: number) => new Date(2026, 11, 11 - days, 9).getTime();
    expect(recentChatDayFor(daysAgo(0), now)).toBe("Today");
    expect(recentChatDayFor(daysAgo(1), now)).toBe("Yesterday");
    expect(recentChatDayFor(daysAgo(3), now)).toBe("This week");
    expect(recentChatDayFor(daysAgo(10), now)).toBe("Older");
    expect(recentChatDayFor(0, now)).toBe("Older");
  });
});
