/**
 * Recent chats split into Team and Private groups over date headings, in the plain and the
 * virtualised list, with closed team chats shown but not editable.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { nowEpochMs, startOfDay } from "@langwatch/time";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  LangyHostApi,
  LangyHostProvider,
  type LangyHostOrganization,
  type LangyHostProject,
  type LangyHostTeam,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { RecentChatsView } from "../recent-chats-view.tsx";

const listRef = vi.hoisted(() => ({ items: [] as LangyConversationListItemDto[] }));
const teamAccessRef = vi.hoisted(() => ({ current: { canTeam: true, isSettled: true } }));

// The network boundary: the list read answers with this test's conversations, already fetched,
// and the team-access read with this test's answer (or none yet).
vi.mock("../../../../../behavior/langy-api.ts", () => ({
  api: {
    langy: {
      teamAccess: {
        useQuery: () =>
          teamAccessRef.current.isSettled
            ? {
                data: { canTeam: teamAccessRef.current.canTeam, members: [] },
                isSuccess: true,
                isError: false,
              }
            : { data: undefined, isSuccess: false, isError: false },
      },
      list: {
        useInfiniteQuery: () => ({
          data: { pages: [{ items: listRef.items, nextCursor: null }] },
          isLoading: false,
          isFetching: false,
          isPlaceholderData: false,
          isFetched: true,
          isError: false,
          error: null,
          refetch: () => Promise.resolve(),
          fetchNextPage: () => Promise.resolve(),
          hasNextPage: false,
          isFetchingNextPage: false,
        }),
      },
    },
  },
}));

class FakeLangyHost extends LangyHostApi {
  project(): LangyHostProject | undefined {
    return { id: "project-support", slug: "support", name: "support" };
  }
  organization(): LangyHostOrganization | undefined {
    return { id: "org-1" };
  }
  team(): LangyHostTeam | undefined {
    return { id: "team-1" };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: "user-1", email: "member@example.com" };
  }
  hasOrganizationPermission() {
    return false;
  }
  hasPermission() {
    return true;
  }
  isLoading() {
    return false;
  }
  isDemoProject() {
    return false;
  }
  route(): LangyRouteReading {
    return { params: {}, query: {}, pathname: "/" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}

// Same calendar day as now even just after midnight, so the Today heading never flakes.
const TODAY_MS = startOfDay(nowEpochMs()).getTime() + 60_000;
const OLDER_MS = nowEpochMs() - 30 * 24 * 60 * 60 * 1_000;

function conversation(
  overrides: Partial<LangyConversationListItemDto> & { id: string; title: string },
): LangyConversationListItemDto {
  return {
    isShared: false,
    isOwn: true,
    origin: "interactive",
    visibility: "private",
    access: "open",
    messageCount: 4,
    lastActivityAtMs: TODAY_MS,
    ...overrides,
  };
}

const onSelect = vi.fn();

const TEAM_MEMBER = { canTeam: true, isSettled: true };
const NO_TEAM = { canTeam: false, isSettled: true };
const NOT_ANSWERED = { canTeam: false, isSettled: false };

function renderRecentChats(
  conversations: LangyConversationListItemDto[],
  teamAccess: { canTeam: boolean; isSettled: boolean } = TEAM_MEMBER,
) {
  listRef.items = conversations;
  teamAccessRef.current = teamAccess;
  return render(
    <DesignSystemProvider forcedTheme="light">
      <LangyHostProvider value={new FakeLangyHost()}>
        <RecentChatsView
          conversations={conversations}
          isLoading={false}
          hasError={false}
          activeConversationId={null}
          onSelect={onSelect}
          onDelete={vi.fn()}
          onRename={() => Promise.resolve()}
          onBack={vi.fn()}
        />
      </LangyHostProvider>
    </DesignSystemProvider>,
  );
}

/** The list as a reader scans it: group headings, day headings and chat titles, in order. */
function listOrder(): string[] {
  const list = screen.getByRole("list", { name: "Recent chats" });
  const nodes = list.querySelectorAll(
    "h3, p[aria-hidden='true'], [data-testid='langy-recent-chat']",
  );
  return Array.from(nodes).map((node) => {
    if (node.tagName === "H3") return `group:${node.textContent}`;
    if (node.tagName === "P") return `day:${node.textContent}`;
    return `chat:${node.getAttribute("aria-label")?.split(", ")[0]}`;
  });
}

function rowOf(name: RegExp): HTMLElement {
  const row = screen.getByRole("button", { name }).closest("li");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

afterEach(() => {
  cleanup();
  onSelect.mockReset();
});

describe("Recent chats in Team and Private groups", () => {
  /** @scenario "Recent chats lists team and private conversations apart" */
  it("lists team conversations under Team and private ones under Private, each with date headings", () => {
    renderRecentChats([
      conversation({ id: "c1", title: "Why refunds escalate", visibility: "team" }),
      conversation({ id: "c2", title: "Draft the release note" }),
      conversation({ id: "c3", title: "Daily insights", visibility: "team", origin: "run" }),
      conversation({
        id: "c4",
        title: "Support board",
        visibility: "team",
        lastActivityAtMs: OLDER_MS,
      }),
      conversation({ id: "c5", title: "Explain trace filters", lastActivityAtMs: OLDER_MS - 1 }),
    ]);

    expect(listOrder()).toEqual([
      "group:Team",
      "day:Today",
      "chat:Why refunds escalate",
      "chat:Daily insights",
      "day:Older",
      "chat:Support board",
      "group:Private",
      "day:Today",
      "chat:Draft the release note",
      "day:Older",
      "chat:Explain trace filters",
    ]);
  });

  it("marks a schedule's conversation under Team as a schedule", () => {
    renderRecentChats([
      conversation({ id: "c1", title: "Daily insights", visibility: "team", origin: "run" }),
      conversation({ id: "c2", title: "Draft the release note" }),
    ]);

    expect(screen.getByRole("button", { name: "Daily insights, schedule, Today" })).toBeTruthy();
    expect(listOrder().slice(0, 3)).toEqual(["group:Team", "day:Today", "chat:Daily insights"]);
  });

  it("hides the Private group when every conversation is a team one", () => {
    renderRecentChats([
      conversation({ id: "c1", title: "Why refunds escalate", visibility: "team" }),
      conversation({ id: "c2", title: "Support board", visibility: "team" }),
    ]);

    expect(screen.getByRole("heading", { name: "Team" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Private" })).toBeNull();
  });

  it("keeps the Private heading for a team member who has only private chats", () => {
    renderRecentChats([
      conversation({ id: "c1", title: "Draft the release note" }),
      conversation({ id: "c2", title: "Explain trace filters", lastActivityAtMs: OLDER_MS }),
    ]);

    expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
    expect(listOrder()).toEqual([
      "group:Private",
      "day:Today",
      "chat:Draft the release note",
      "day:Older",
      "chat:Explain trace filters",
    ]);
  });

  it("shows today's date-only list to someone who cannot use team conversations", () => {
    renderRecentChats(
      [
        conversation({ id: "c1", title: "Onboard my agent" }),
        conversation({
          id: "c2",
          title: "Set up Claude Code",
          visibility: "team",
          lastActivityAtMs: OLDER_MS,
        }),
      ],
      NO_TEAM,
    );

    expect(listOrder()).toEqual([
      "day:Today",
      "chat:Onboard my agent",
      "day:Older",
      "chat:Set up Claude Code",
    ]);
  });

  it("draws no Team chrome before team access has answered", () => {
    renderRecentChats(
      [
        conversation({ id: "c1", title: "Why refunds escalate", visibility: "team" }),
        conversation({ id: "c2", title: "Draft the release note" }),
      ],
      NOT_ANSWERED,
    );

    expect(listOrder()).toEqual([
      "day:Today",
      "chat:Why refunds escalate",
      "chat:Draft the release note",
    ]);
  });

  it("drops a group the search empties", async () => {
    const user = userEvent.setup();
    renderRecentChats(
      Array.from({ length: 8 }, (_, index) =>
        conversation({
          id: `c${index}`,
          title: index < 4 ? `Team topic ${index}` : `Private note ${index}`,
          visibility: index < 4 ? "team" : "private",
          lastActivityAtMs: TODAY_MS - index,
        }),
      ),
    );

    await user.type(screen.getByRole("textbox", { name: "Search chats" }), "private note");

    expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Private" })).toBeTruthy();
  });
});

describe("Closed team conversations in Recent chats", () => {
  const closedChat = conversation({
    id: "closed-1",
    title: "Why refunds escalate",
    visibility: "team",
    access: "closed",
    messageCount: 0,
  });

  it("lists a closed team chat under Team for someone still on the team", () => {
    renderRecentChats([closedChat, conversation({ id: "c2", title: "Explain trace filters" })]);

    expect(listOrder()).toEqual([
      "group:Team",
      "day:Today",
      "chat:Why refunds escalate",
      "group:Private",
      "day:Today",
      "chat:Explain trace filters",
    ]);
  });

  it("shows a former member the closed chat under Team, closed, openable and with no row actions", async () => {
    const user = userEvent.setup();
    renderRecentChats(
      [closedChat, conversation({ id: "c2", title: "Explain trace filters" })],
      NO_TEAM,
    );

    expect(listOrder()).toEqual([
      "group:Team",
      "day:Today",
      "chat:Why refunds escalate",
      "group:Private",
      "day:Today",
      "chat:Explain trace filters",
    ]);
    const closedRow = rowOf(/^Why refunds escalate, closed, Today$/);
    expect(within(closedRow).getByText("Closed")).toBeTruthy();
    expect(within(closedRow).queryByRole("button", { name: "Conversation actions" })).toBeNull();
    expect(
      within(rowOf(/^Explain trace filters, Today$/)).getByRole("button", {
        name: "Conversation actions",
      }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Why refunds escalate, closed/ }));
    expect(onSelect).toHaveBeenCalledWith("closed-1");
  });
});

describe("Recent chats past the virtualised threshold", () => {
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

  // jsdom lays nothing out: give the scroller room for every row so the virtualiser draws them all.
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.getAttribute("aria-label") === "Recent chats" ? 10_000 : 30;
      },
    });
  });
  afterAll(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });

  it("keeps the Team and Private groups and their date headings in the virtualised list", async () => {
    renderRecentChats(
      Array.from({ length: 60 }, (_, index) => {
        const team = index % 2 === 0;
        return conversation({
          id: `c${index}`,
          title: `${team ? "Team" : "Private"} chat ${index}`,
          visibility: team ? "team" : "private",
          lastActivityAtMs: index < 40 ? TODAY_MS - index : OLDER_MS - index,
        });
      }),
    );

    await screen.findByRole("heading", { name: "Private" });
    const list = screen.getByRole("list", { name: "Recent chats" });
    expect(list.querySelector("[data-index]")).not.toBeNull();

    const order = listOrder();
    const privateAt = order.indexOf("group:Private");
    expect(order.slice(0, 2)).toEqual(["group:Team", "day:Today"]);
    expect(order.slice(privateAt, privateAt + 2)).toEqual(["group:Private", "day:Today"]);
    expect(order.slice(0, privateAt)).toContain("day:Older");
    expect(order.slice(privateAt)).toContain("day:Older");
    expect(order.slice(0, privateAt).filter((entry) => entry.startsWith("chat:Private"))).toEqual(
      [],
    );
    expect(order.slice(privateAt).filter((entry) => entry.startsWith("chat:Team"))).toEqual([]);
    expect(order.filter((entry) => entry.startsWith("chat:"))).toHaveLength(60);
  });
});
