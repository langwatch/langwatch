/**
 * The recent-chats list as one flat row model: group headings, day headings and chats in
 * render order, so the plain list and the virtualised list draw the same rows.
 */
import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";
import { startOfDay } from "@langwatch/time";

import { formatLangyConversationDate } from "../../transcript/model/langy-conversation-date.ts";

/** A conversation whose title subscriber hasn't landed yet still needs a name. */
const UNTITLED = "Untitled chat";

const DAY_MS = 24 * 60 * 60 * 1_000;

/** The day buckets the list groups under, newest first. */
export type RecentChatDay = "Today" | "Yesterday" | "This week" | "Older";

/** Who a conversation belongs to: the project's team, or its owner alone. */
export type RecentChatGroup = LangyConversationVisibility;

/** The two groups in the order the list shows them. */
const GROUP_ORDER: readonly RecentChatGroup[] = [
  LANGY_CONVERSATION_VISIBILITY.TEAM,
  LANGY_CONVERSATION_VISIBILITY.PRIVATE,
];

/** One conversation as the list shows it. */
export interface RecentChat {
  value: string;
  title: string;
  /** True when the title is a stand-in, so the row can say so quietly. */
  untitled: boolean;
  searchText: string;
  lastActivityAtMs: number;
  dateLabel: string;
  day: RecentChatDay;
  messageCount: number;
  group: RecentChatGroup;
  /** Started by a schedule run rather than by a person. */
  isSchedule: boolean;
  /** A team conversation the reader lost access to: shown by title, never opened for editing. */
  isClosed: boolean;
}

/** One rendered line of the list. */
export type RecentChatRow =
  | { kind: "group"; key: string; group: RecentChatGroup }
  | { kind: "day"; key: string; day: RecentChatDay; afterGroup: boolean }
  | { kind: "chat"; key: string; chat: RecentChat; showDate: boolean };

/**
 * The day bucket a conversation's last activity falls in. Same start-of-day arithmetic
 * as `formatLangyConversationDate`, coarser buckets.
 */
export function recentChatDayFor({
  timestampMs,
  nowMs,
}: {
  timestampMs: number;
  nowMs: number;
}): RecentChatDay {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "Older";
  const startOfToday = startOfDay(nowMs).getTime();
  const startOfDate = startOfDay(timestampMs).getTime();
  const dayDifference = Math.round((startOfToday - startOfDate) / DAY_MS);
  if (dayDifference <= 0) return "Today";
  if (dayDifference === 1) return "Yesterday";
  if (dayDifference < 7) return "This week";
  return "Older";
}

/**
 * One list entry per conversation, in the server's newest-first order. `nowMs` comes from the
 * caller so this stays pure: the day labels are relative to it.
 */
export function recentChatsFrom({
  conversations,
  nowMs,
}: {
  conversations: LangyConversationListItemDto[];
  nowMs: number;
}): RecentChat[] {
  return conversations.map((conversation) => {
    const raw = conversation.title?.trim() ?? "";
    const untitled = raw.length === 0;
    const title = untitled ? UNTITLED : raw;
    return {
      value: conversation.id,
      title,
      untitled,
      searchText: title.toLowerCase(),
      lastActivityAtMs: conversation.lastActivityAtMs,
      dateLabel: formatLangyConversationDate(conversation.lastActivityAtMs, nowMs),
      day: recentChatDayFor({ timestampMs: conversation.lastActivityAtMs, nowMs }),
      messageCount: conversation.messageCount,
      group: conversation.visibility,
      isSchedule: conversation.origin === LANGY_CONVERSATION_ORIGIN.RUN,
      isClosed: conversation.access === LANGY_CONVERSATION_ACCESS.CLOSED,
    };
  });
}

/** Day headings over chats; Today and Yesterday rows leave the date to their heading. */
function dayRows({
  chats,
  keyPrefix,
  afterGroup,
}: {
  chats: RecentChat[];
  keyPrefix: string;
  afterGroup: boolean;
}): RecentChatRow[] {
  const rows: RecentChatRow[] = [];
  chats.forEach((chat, index) => {
    if (chat.day !== chats[index - 1]?.day) {
      rows.push({
        kind: "day",
        key: `${keyPrefix}day:${chat.day}:${chat.value}`,
        day: chat.day,
        afterGroup: afterGroup && index === 0,
      });
    }
    rows.push({
      kind: "chat",
      key: chat.value,
      chat,
      showDate: chat.day !== "Today" && chat.day !== "Yesterday",
    });
  });
  return rows;
}

/**
 * Whether the list splits into Team and Private. Nothing splits until the server's
 * team-access answer arrives. Then a team member splits, and so does a former member with
 * a loaded closed team chat, which they see under Team beside their Private chats.
 */
export function recentChatsSplit({
  canTeam,
  isSettled,
  chats,
}: {
  canTeam: boolean;
  isSettled: boolean;
  chats: RecentChat[];
}): boolean {
  if (!isSettled) return false;
  return canTeam || chats.some((chat) => chat.isClosed);
}

/**
 * The flat rows for a list of chats: under Team and Private headings when `split`, else
 * date headings alone. A group with no chats (after a search, say) is left out. Split over
 * the loaded pages of the one list, so an older team chat arrives with "Load older".
 */
export function recentChatRows({
  chats,
  split,
}: {
  chats: RecentChat[];
  split: boolean;
}): RecentChatRow[] {
  if (!split) return dayRows({ chats, keyPrefix: "", afterGroup: false });
  return GROUP_ORDER.flatMap((group): RecentChatRow[] => {
    const inGroup = chats.filter((chat) => chat.group === group);
    if (inGroup.length === 0) return [];
    return [
      { kind: "group", key: `group:${group}`, group },
      ...dayRows({ chats: inGroup, keyPrefix: `${group}:`, afterGroup: true }),
    ];
  });
}
