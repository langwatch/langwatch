/**
 * Where team is not on offer (personal project, off the team, failed read): the plain panel.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { nowEpochMs, startOfDay } from "@langwatch/time";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatTransport, UIMessage } from "ai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

if (typeof window !== "undefined" && !window.ResizeObserver) {
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    currentDrawer: undefined,
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    goBack: vi.fn(),
  }),
}));

const transportRef = vi.hoisted(() => ({ current: null as ChatTransport<UIMessage> | null }));
const chatSend = vi.hoisted(() => ({ sendMessage: vi.fn() }));

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: { transport: ChatTransport<UIMessage> }) => {
    transportRef.current = options.transport;
    return {
      messages: [],
      sendMessage: chatSend.sendMessage,
      stop: vi.fn(),
      status: "ready",
      setMessages: vi.fn(),
      error: undefined,
      clearError: vi.fn(),
      regenerate: vi.fn(),
      resumeStream: vi.fn(),
    };
  },
}));

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

/** Every flag is off unless a describe turns the release on; the beforeEach below resets it. */
const flags = vi.hoisted(() => ({ released: false }));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: flags.released, isLoading: false }),
}));

const listRef = vi.hoisted(() => ({ items: [] as LangyConversationListItemDto[] }));

/** The `langy.teamAccess` read as a tiny store, so a test can let the answer arrive mid-render. */
const teamAccess = vi.hoisted(() => {
  type Answer = {
    canTeam: boolean;
    members: { userId: string; name: string; image: null }[];
    membersTruncated: boolean;
    latestTeamConversationId: string | null;
  };
  type Read = { data: Answer | undefined; isSuccess: boolean; isError: boolean; isLoading?: true };
  const UNANSWERED: Read = { data: undefined, isSuccess: false, isError: false };
  const LOADING: Read = { ...UNANSWERED, isLoading: true };
  const NO_TEAM_ANSWER: Answer = {
    canTeam: false,
    members: [],
    membersTruncated: false,
    latestTeamConversationId: null,
  };
  const NO_TEAM: Read = { data: NO_TEAM_ANSWER, isSuccess: true, isError: false };
  const TEAM: Read = {
    data: {
      canTeam: true,
      members: [{ userId: "user-1", name: "Ana Lima", image: null }],
      membersTruncated: false,
      latestTeamConversationId: "t1",
    },
    isSuccess: true,
    isError: false,
  };
  const TEAM_NO_CHAT: Read = {
    ...TEAM,
    data: { ...TEAM.data!, latestTeamConversationId: null },
  };
  const FAILED: Read = { data: undefined, isSuccess: false, isError: true };
  const listeners = new Set<() => void>();
  let query: Read = NO_TEAM;
  const set = (next: typeof query) => {
    query = next;
    listeners.forEach((listener) => listener());
  };
  return {
    read: () => query,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unanswered: () => set(UNANSWERED),
    loading: () => set(LOADING),
    answerNoTeam: () => set(NO_TEAM),
    answerTeam: () => set(TEAM),
    answerTeamWithNoChat: () => set(TEAM_NO_CHAT),
    fail: () => set(FAILED),
  };
});

/** Every `langy.detail` read that was armed: a disabled query reads nothing, as in react-query. */
const detailReads = vi.hoisted(() => ({ armed: 0 }));

const mutation = vi.fn();

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { useSyncExternalStore } = await import("react");
  const { createTrpcUtils, idleQuery, withFallback, modelProviderRouter } =
    await import("../../../__tests__/support/langy-api-mock.ts");

  const trpcUtils = createTrpcUtils({
    client: {
      langy: {
        createConversation: {
          mutate: (input: unknown) => mutation("langy.createConversation", input),
        },
        continueConversation: {
          mutate: (input: unknown) => mutation("langy.continueConversation", input),
        },
        onTurnStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
      },
    },
  });

  return {
    api: withFallback({
      langy: withFallback({
        list: {
          useInfiniteQuery: () => ({
            ...idleQuery(),
            data: { pages: [{ items: listRef.items, nextCursor: null }] },
            fetchNextPage: () => Promise.resolve(),
            hasNextPage: false,
            isFetchingNextPage: false,
          }),
        },
        teamAccess: {
          useQuery: () => useSyncExternalStore(teamAccess.subscribe, teamAccess.read),
        },
        detail: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
            if (options?.enabled === false) return { ...idleQuery(), isFetched: false };
            detailReads.armed += 1;
            return { ...idleQuery(), isLoading: true, isFetched: false };
          },
        },
        modelsAllowed: {
          useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
        },
        messages: {
          useQuery: () => ({
            data: undefined,
            isLoading: false,
            isFetching: false,
            isError: false,
          }),
        },
        stopTurn: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
        onConversationUpdate: { useSubscription: () => undefined },
      }),
      useUtils: () => trpcUtils,
      useContext: () => trpcUtils,
      modelProvider: modelProviderRouter({
        getResolvedDefault: {
          useQuery: () => ({
            data: { model: "openai/gpt-5-mini" },
            isLoading: false,
            isSuccess: true,
            isError: false,
            refetch: () => Promise.resolve(),
          }),
        },
      }),
    }),
  };
});

import { createLangyAsk } from "../../../../../behavior/langy-ask.capability.ts";
import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyHostTeam,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { useLangyMessageQueue } from "../../../../composer/behavior/langy-message-queue.store.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import { LangySidecar } from "../langy-panel.tsx";

/** A person in their own personal project, where coding agents live. */
class PersonalProjectHost extends LangyHostApi {
  project() {
    return { id: "project-personal", slug: "personal", name: "My workspace" };
  }
  organization() {
    return { id: "org-1" };
  }
  team(): LangyHostTeam {
    return { id: "team-personal", isPersonal: true, members: [{ userId: "user-1" }] };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: "user-1", email: "ana@example.com" };
  }
  hasOrganizationPermission() {
    return false;
  }
  hasPermission(_permission: string) {
    return true;
  }
  isLoading() {
    return false;
  }
  isDemoProject() {
    return false;
  }
  route(): LangyRouteReading {
    return { params: {}, query: {}, pathname: "/personal/traces" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}

/** A Member of a team project, whose team read may still fail. */
class TeamMemberHost extends PersonalProjectHost {
  project() {
    return { id: "project-support", slug: "support", name: "support" };
  }
  team(): LangyHostTeam {
    return { id: "team-1", isPersonal: false, members: [{ userId: "user-1" }] };
  }
  route(): LangyRouteReading {
    return { params: {}, query: {}, pathname: "/support/traces" };
  }
}

/** Someone whose role lets them use Langy in the team project but who is not on its team. */
class OffTeamHost extends TeamMemberHost {
  hasPermission(permission: string) {
    return permission === "langy:view";
  }
}

// Same calendar day as now even just after midnight, so the Today heading never flakes.
const TODAY_MS = startOfDay(nowEpochMs()).getTime() + 60_000;
const OLDER_MS = nowEpochMs() - 30 * 24 * 60 * 60 * 1_000;

function listedChat({
  id,
  title,
  lastActivityAtMs = TODAY_MS,
  visibility = "private",
}: {
  id: string;
  title: string;
  lastActivityAtMs?: number;
  visibility?: LangyConversationListItemDto["visibility"];
}): LangyConversationListItemDto {
  return {
    id,
    title,
    isShared: false,
    isOwn: true,
    origin: "interactive",
    visibility,
    access: "open",
    messageCount: 4,
    lastActivityAtMs,
  };
}

const PERSONAL_CHATS = [
  listedChat({ id: "c1", title: "Onboard my agent" }),
  listedChat({ id: "c2", title: "Set up Claude Code", lastActivityAtMs: OLDER_MS }),
];
const PERSONAL_LIST_ORDER = [
  "day:Today",
  "chat:Onboard my agent",
  "day:Older",
  "chat:Set up Claude Code",
];

function renderPanel({ host }: { host: LangyHostApi }) {
  return render(<LangySidecar />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <DesignSystemProvider forcedTheme="light">
        <LangyHostProvider value={host}>
          <LangyProvider>{children}</LangyProvider>
        </LangyHostProvider>
      </DesignSystemProvider>
    ),
  });
}

const teamMarker = () => screen.queryByRole("button", { name: /^Team/ });
const newChatButton = () => screen.findByRole("button", { name: "New chat" });
const openingSettled = () =>
  waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));

async function openRecentChats(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Recent chats" }));
  await screen.findByRole("list", { name: "Recent chats" });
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

function expectNoGroupHeadings() {
  expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Private" })).toBeNull();
}

/** The first send of the open chat, through the panel's own transport. */
async function sendFirstMessage() {
  await waitFor(() => expect(transportRef.current).not.toBeNull());
  await act(async () => {
    await transportRef.current!.sendMessages({
      trigger: "submit-message",
      chatId: "chat-1",
      messageId: undefined,
      abortSignal: undefined,
      messages: [{ id: "message-1", role: "user", parts: [{ type: "text", text: "hello" }] }],
    });
  });
}

function createInput(): Record<string, unknown> {
  const call = mutation.mock.calls.find(([path]) => path === "langy.createConversation");
  expect(call).toBeDefined();
  return call![1] as Record<string, unknown>;
}

beforeEach(() => {
  teamAccess.answerNoTeam();
  listRef.items = PERSONAL_CHATS;
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  detailReads.armed = 0;
  mutation.mockReset();
  mutation.mockResolvedValue({ conversationId: "conv-new", turnId: "turn-1" });
  useLangyMessageQueue.getState().clear();
  window.localStorage.clear();
  // A person arriving in the project with nothing chosen yet, as on a first open.
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    activeConversationId: null,
    activeConversationScope: null,
    historyLoadConversationId: null,
    awaitingOpeningChoice: true,
    draftVisibility: null,
    pendingPrompt: null,
    pendingKickoff: null,
    chatStart: null,
    unconfirmedConversations: {},
    startedVisibility: {},
    turnPhase: "idle",
  });
});

afterEach(() => {
  cleanup();
  flags.released = false;
});

describe("given a person opens Langy in their personal project", () => {
  /** @scenario "Langy in a personal project opens a private conversation" */
  it("opens a new chat with no Team marker whose first send asks for a private conversation", async () => {
    renderPanel({ host: new PersonalProjectHost() });

    await openingSettled();
    expect(useLangyStore.getState().activeConversationId).toBeNull();
    expect(teamMarker()).toBeNull();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });

  /** @scenario "Recent chats in a personal project has no Team group" */
  it("lists Recent chats under date headings with no Team or Private group", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new PersonalProjectHost() });

    await openRecentChats(user);

    expect(listOrder()).toEqual(PERSONAL_LIST_ORDER);
    expectNoGroupHeadings();
  });
});

describe("given team Langy is off and a reload restores a chat the list does not hold yet", () => {
  /** @scenario "With team Langy off, a restored conversation opens without waiting for a team check" */
  it("asks no detail read and keeps the composer", async () => {
    listRef.items = [];
    useLangyStore.setState({ activeConversationId: "restored-1", awaitingOpeningChoice: false });

    renderPanel({ host: new PersonalProjectHost() });

    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    expect(detailReads.armed).toBe(0);
  });
});

describe("given Langy has not yet heard whether team is on offer in a personal project", () => {
  beforeEach(() => {
    teamAccess.unanswered();
  });

  /** @scenario "No team chrome shows while Langy checks whether team is on offer" */
  it("draws no Team marker, menu or group while waiting, nor once the answer is no", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new PersonalProjectHost() });

    // A menu trigger carries aria-haspopup; the plain button never does.
    expect(await newChatButton()).not.toHaveAttribute("aria-haspopup");
    expect(teamMarker()).toBeNull();
    expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    await openRecentChats(user);
    expect(listOrder()).toEqual(PERSONAL_LIST_ORDER);
    expectNoGroupHeadings();

    act(() => teamAccess.answerNoTeam());

    await openingSettled();
    expect(useLangyStore.getState().activeConversationId).toBeNull();
    expect(teamMarker()).toBeNull();
    expect(listOrder()).toEqual(PERSONAL_LIST_ORDER);
    expectNoGroupHeadings();
    await user.click(await newChatButton());
    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});

describe("given a person off the team opens Langy in a team project", () => {
  beforeEach(() => {
    // The server lists an off-team person's own chats only: none of the team's.
    listRef.items = [listedChat({ id: "c1", title: "Explain trace filters" })];
  });

  it("starts a private chat from New chat at once, with no chooser and no Team marker", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new OffTeamHost() });
    await openingSettled();

    await user.click(await newChatButton());

    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(teamMarker()).toBeNull();
    // Own access for a private turn: langy-turn-preparation.service.unit.test.ts.
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });

  /** @scenario "Someone off the team who never took part in a team conversation sees none" */
  it("lists no team conversation and New chat offers none", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new OffTeamHost() });

    await openRecentChats(user);

    expect(listOrder()).toEqual(["day:Today", "chat:Explain trace filters"]);
    expectNoGroupHeadings();
    await user.click(await newChatButton());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});

describe("given a team member whose team read fails", () => {
  beforeEach(() => {
    flags.released = true;
    teamAccess.fail();
    listRef.items = [
      listedChat({ id: "t1", title: "Refund triage", visibility: "team" }),
      listedChat({ id: "c1", title: "Explain trace filters" }),
    ];
  });

  // A failure is not an answer: the opening rule stays armed for a later read that succeeds.
  it("stays on a new chat with no Team marker, not on the team conversation", async () => {
    renderPanel({ host: new TeamMemberHost() });

    await newChatButton();

    expect(useLangyStore.getState().activeConversationId).toBeNull();
    expect(teamMarker()).toBeNull();
    expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
  });

  /** @scenario A first message sent after a failed team access read starts a plain private chat */
  it("offers a plain New chat whose first send asks for a private conversation", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new TeamMemberHost() });

    expect(await newChatButton()).not.toHaveAttribute("aria-haspopup");
    await user.click(await newChatButton());
    expect(screen.queryByRole("menuitem")).toBeNull();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });

  /** @scenario A failed team access read leaves the opening to the next try */
  it("keeps the chat they started when a later read finds team on offer", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new TeamMemberHost() });
    await user.click(await newChatButton());
    expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);

    await act(async () => teamAccess.answerTeam());

    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    expect(useLangyStore.getState().activeConversationId).toBeNull();
  });

  it("lists Recent chats under date headings with no Team or Private group", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new TeamMemberHost() });

    await openRecentChats(user);

    expect(listOrder()).toEqual(["day:Today", "chat:Refund triage", "chat:Explain trace filters"]);
    expectNoGroupHeadings();
  });
});

describe("given team Langy is not released for the organisation", () => {
  beforeEach(() => {
    // While the flag is off the server answers that team is not on offer, team members included.
    teamAccess.answerNoTeam();
    listRef.items = [listedChat({ id: "c1", title: "Explain trace filters" })];
  });

  /** @scenario "Without the release flag, Langy works as today" */
  it("opens a plain panel: no Team marker, no chooser on New chat, no Team group in Recent chats", async () => {
    const user = userEvent.setup();
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();

    expect(useLangyStore.getState().activeConversationId).toBeNull();
    expect(teamMarker()).toBeNull();
    expect(await newChatButton()).not.toHaveAttribute("aria-haspopup");
    await user.click(await newChatButton());
    expect(screen.queryByRole("menuitem")).toBeNull();
    await openRecentChats(user);
    expect(listOrder()).toEqual(["day:Today", "chat:Explain trace filters"]);
    expectNoGroupHeadings();
  });
});

describe("given team is on offer in the project", () => {
  beforeEach(() => {
    flags.released = true;
    // No team conversation yet, so the panel opens on a new chat for the question to start.
    teamAccess.answerTeamWithNoChat();
    listRef.items = [];
  });

  /**
   * Asks the question as `askedFrom` would, then returns what its new conversation was
   * created as.
   */
  function sendThroughTransport() {
    // The engine hands the question to the panel's real transport, as it does on a send.
    chatSend.sendMessage.mockImplementation(async (message: { parts: unknown[] }) => {
      await transportRef.current!.sendMessages({
        trigger: "submit-message",
        chatId: "chat-1",
        messageId: undefined,
        abortSignal: undefined,
        messages: [{ id: "message-1", role: "user", parts: message.parts as never }],
      });
    });
  }

  async function askAndCreate({ askedFrom }: { askedFrom: string | undefined }) {
    sendThroughTransport();
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();

    act(() => useLangyStore.getState().askLangy("why did this trace fail?", askedFrom));

    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith("langy.createConversation", expect.anything()),
    );
    expect(chatSend.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      parts: [{ text: "why did this trace fail?" }],
    });
    return createInput();
  }

  async function startTeamFromNewChat() {
    const user = userEvent.setup();
    await user.click(await newChatButton());
    await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
    return useLangyStore.getState().draftVisibility;
  }

  async function startPrivateFromNewChat() {
    const user = userEvent.setup();
    await user.click(await newChatButton());
    await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
    expect(useLangyStore.getState().draftVisibility).toBe("private");
  }

  /** @scenario "A question asked from a page starts a private conversation, even where team is on offer" */
  it("creates the page question's conversation as private, and New chat still starts a team one", async () => {
    expect(await askAndCreate({ askedFrom: "trace-page" })).toMatchObject({
      visibility: "private",
    });
    expect(teamMarker()).toBeNull();
    expect(await startTeamFromNewChat()).toBe("team");
  });

  /** @scenario "A question asked from the command bar starts a private conversation, even where team is on offer" */
  it("creates the command bar question's conversation as private, and New chat still starts a team one", async () => {
    // The command bar hands its question over without saying which page it was asked from.
    expect(await askAndCreate({ askedFrom: undefined })).toMatchObject({ visibility: "private" });
    expect(await startTeamFromNewChat()).toBe("team");
  });

  /** Renders the panel on its default new chat, which wears the Team marker before `start`. */
  async function startFromPage(start: () => void) {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    act(start);
    await waitFor(() => expect(teamMarker()).toBeNull());
    await sendFirstMessage();
    return createInput();
  }

  /** @scenario "A conversation started from a page or a board is private, even where team is on offer" */
  it("creates a draft a page seeded as private, and New chat still starts a team one", async () => {
    const seeded = await startFromPage(() =>
      createLangyAsk().ask({ draft: 'Follow up on the insight "Costs doubled": ' }),
    );

    expect(seeded).toMatchObject({ visibility: "private" });
    expect(await startTeamFromNewChat()).toBe("team");
  });

  /** Seeds a draft about a board into the new chat, then moves the screen on so it is dropped. */
  function seedThenDrop() {
    const ask = createLangyAsk();
    const about = { ref: "board-costs" };
    act(() => {
      ask.ask({ draft: 'Follow up on the insight "Costs doubled": ', about });
      ask.onScreen(about);
    });
    expect(teamMarker()).toBeNull();
    act(() => ask.onScreen({ ref: "board-latency" }));
    expect(useLangyStore.getState().draft).toBe("");
  }

  /** @scenario "A dropped page draft does not keep the new conversation private" */
  it("starts the person's own question as team once a page draft is dropped", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();

    seedThenDrop();

    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "team" });
  });

  /** @scenario "A dropped page draft does not keep the new conversation private" */
  it("keeps a team pick from New chat once a page draft it was given is dropped", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    expect(await startTeamFromNewChat()).toBe("team");

    seedThenDrop();

    // The page's pick is held until the send decides; the marker shows what the send will be.
    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "team" });
  });

  /** @scenario "A dropped page draft does not keep the new conversation private" */
  it("keeps a private pick from New chat once a page draft it was given is dropped", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    await startPrivateFromNewChat();

    seedThenDrop();

    expect(useLangyStore.getState().draftVisibility).toBe("private");
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
    expect(teamMarker()).toBeNull();
  });

  /** @scenario "A dropped page draft does not keep the new conversation private" */
  it("goes back to team once a second page draft replaces the first and is dropped", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    const ask = createLangyAsk();
    const costs = { ref: "board-costs" };
    const latency = { ref: "board-latency" };
    act(() => {
      ask.ask({ draft: 'Follow up on the insight "Costs doubled": ', about: costs });
      ask.onScreen(costs);
      ask.ask({ draft: 'Follow up on the insight "Latency rose": ', about: latency });
      ask.onScreen(latency);
    });
    expect(teamMarker()).toBeNull();

    act(() => ask.onScreen({ ref: "board-errors" }));

    expect(useLangyStore.getState().draft).toBe("");
    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "team" });
  });

  /** @scenario "A page draft leaves a later new chat as the person started it" */
  it("keeps the words and the private pick of a chat started after the page draft", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    const ask = createLangyAsk();
    const about = { ref: "board-costs" };
    const draft = 'Follow up on the insight "Costs doubled": ';
    act(() => {
      ask.ask({ draft, about });
      ask.onScreen(about);
    });
    await startPrivateFromNewChat();
    act(() => useLangyStore.getState().setDraft(draft));

    act(() => ask.onScreen({ ref: "board-latency" }));

    expect(useLangyStore.getState().draft).toBe(draft);
    expect(useLangyStore.getState().draftVisibility).toBe("private");
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });

  /** @scenario "A conversation started from a page or a board is private, even where team is on offer" */
  it("keeps a sent page draft private when the screen changes after", async () => {
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    const ask = createLangyAsk();
    const about = { ref: "board-costs" };
    act(() => {
      ask.ask({ draft: 'Follow up on the insight "Costs doubled": ', about });
      ask.onScreen(about);
    });

    await sendFirstMessage();
    act(() => ask.onScreen({ ref: "board-latency" }));

    expect(useLangyStore.getState().draftVisibility).toBe("private");
    expect(teamMarker()).toBeNull();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });

  const COSTS = 'Follow up on the insight "Costs doubled": ';
  const LATENCY = 'Follow up on the insight "Latency rose": ';
  const OWN = "Where do the errors come from?";
  const ELSEWHERE = { ref: "board-errors" };
  const COSTS_CONTEXT = {
    kind: "dashboard",
    ref: "board-costs",
    label: "Costs",
    key: "dashboard:board-costs",
  } as const;
  type Ask = ReturnType<typeof createLangyAsk>;
  type Row = {
    state: string;
    /** Everything before the first message the row checks. */
    arrange: (ask: Ask) => void | Promise<void>;
    /** That message going out; the person's own question unless the row says otherwise. */
    send?: () => Promise<void>;
  };

  function seedAbout(
    ask: Ask,
    ref: string,
    { draft = COSTS, context = [] }: Pick<Parameters<Ask["ask"]>[0], "draft" | "context"> = {},
  ) {
    act(() => {
      ask.ask({ draft, about: { ref }, context });
      ask.onScreen({ ref });
    });
  }

  const moveOn = (ask: Ask) => act(() => ask.onScreen(ELSEWHERE));
  const clearDraft = () => act(() => useLangyStore.getState().setDraft(""));

  /** Sends what the composer holds, after writing `text` in it when given, as Enter does. */
  async function sendFromComposer(text?: string) {
    if (text !== undefined) act(() => useLangyStore.getState().setDraft(text));
    await userEvent.setup().type(await screen.findByRole("textbox"), "{Enter}");
  }

  /** A first send from the composer whose create fails, handed back as the panel does. */
  async function failFromComposer(text?: string) {
    mutation.mockRejectedValueOnce(new Error("create failed"));
    await sendFromComposer(text);
    await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("idle"));
  }

  const creates = () =>
    mutation.mock.calls
      .filter(([path]) => path === "langy.createConversation")
      .map(([, input]) => input as Record<string, unknown>);

  const RESTORES: Row[] = [
    {
      state: "the page draft was dropped with its context",
      arrange: (ask) => {
        seedAbout(ask, "board-costs", { context: [COSTS_CONTEXT] });
        moveOn(ask);
      },
    },
    {
      state: "the person cleared the page draft and took its context off",
      arrange: (ask) => {
        seedAbout(ask, "board-costs", { context: [COSTS_CONTEXT] });
        clearDraft();
        act(() => useLangyStore.getState().detachContext(COSTS_CONTEXT.key));
      },
    },
    {
      state: "their own question failed once and is sent again",
      arrange: async (ask) => {
        seedAbout(ask, "board-costs");
        moveOn(ask);
        await failFromComposer(OWN);
      },
      send: () => sendFromComposer(),
    },
  ];

  const STAYS_PRIVATE: Row[] = [
    {
      state: "the first of two page drafts left its context on",
      arrange: (ask) => {
        seedAbout(ask, "board-costs", { context: [COSTS_CONTEXT] });
        clearDraft();
        seedAbout(ask, "board-latency", { draft: LATENCY });
        moveOn(ask);
      },
    },
    {
      state: "the second of two page drafts was cleared with its context on",
      arrange: (ask) => {
        seedAbout(ask, "board-latency", { draft: LATENCY });
        clearDraft();
        seedAbout(ask, "board-costs", { context: [COSTS_CONTEXT] });
        clearDraft();
        moveOn(ask);
      },
    },
    {
      state: "a chip on the page is chosen",
      arrange: (ask) => {
        seedAbout(ask, "board-costs");
        moveOn(ask);
        act(() => useLangyStore.getState().chooseChip("chip-on-page"));
      },
    },
    {
      state: "the person edited the page draft",
      arrange: (ask) => {
        seedAbout(ask, "board-costs");
        act(() => useLangyStore.getState().setDraft(`${COSTS} why?`));
        moveOn(ask);
      },
      send: () => sendFromComposer(),
    },
    {
      state: "the page draft failed to send and their own words follow",
      arrange: async (ask) => {
        seedAbout(ask, "board-costs");
        await failFromComposer();
      },
    },
    {
      state: "the page draft is still being sent",
      arrange: async (ask) => {
        seedAbout(ask, "board-costs");
        mutation.mockReturnValueOnce(new Promise(() => undefined));
        await sendFromComposer();
        moveOn(ask);
      },
      send: async () => undefined,
    },
    {
      state: "the page draft was queued while Langy checked team access",
      arrange: async (ask) => {
        act(() => teamAccess.loading());
        seedAbout(ask, "board-costs");
        await sendFromComposer();
        expect(useLangyStore.getState().draft).toBe("");
      },
      send: async () => act(() => teamAccess.answerTeamWithNoChat()),
    },
    {
      state: "a page question waits to be sent",
      arrange: (ask) => {
        seedAbout(ask, "board-costs");
        act(() => teamAccess.loading());
        act(() => ask.ask({ question: "Why did costs double?" }));
      },
      send: async () => act(() => teamAccess.answerTeamWithNoChat()),
    },
    {
      state: "the person picked private before the page wrote in",
      arrange: async (ask) => {
        await startPrivateFromNewChat();
        seedAbout(ask, "board-costs");
        moveOn(ask);
      },
    },
  ];

  /** Renders a new chat and sets the row up, up to the message it checks. */
  async function arrangeRow({ arrange }: Row) {
    sendThroughTransport();
    renderPanel({ host: new TeamMemberHost() });
    await openingSettled();
    await arrange(createLangyAsk());
  }

  /** Sends the row's message and returns the kinds every create so far asked for. */
  async function createdVisibilities({ send = () => sendFromComposer(OWN) }: Row) {
    await send();
    await waitFor(() => expect(creates()).not.toHaveLength(0));
    return new Set(creates().map((input) => input.visibility));
  }

  /**
   * @scenario "A dropped page draft does not keep the new conversation private"
   * @scenario "A page draft cleared by hand does not keep the new conversation private"
   */
  it.each(RESTORES)(
    "starts as the chat was before the page once nothing of the page is in it: $state",
    async (row) => {
      await arrangeRow(row);

      expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
      expect(await createdVisibilities(row)).toEqual(new Set(["team"]));
    },
  );

  /**
   * @scenario "A dropped page draft does not keep the new conversation private"
   * @scenario "A page draft cleared by hand does not keep the new conversation private"
   * @scenario "A new chat a page wrote into stays private while anything of the page is in it"
   */
  it.each(STAYS_PRIVATE)(
    "keeps the chat private while anything of the page is in it or was sent: $state",
    async (row) => {
      await arrangeRow(row);

      expect(teamMarker()).toBeNull();
      expect(await createdVisibilities(row)).toEqual(new Set(["private"]));
    },
  );

  /** @scenario "A conversation started from a page or a board is private, even where team is on offer" */
  it("creates a chat about a board as private, and New chat still starts a team one", async () => {
    const aboutBoard = await startFromPage(() =>
      createLangyAsk().startChat({
        title: "Weekly costs",
        intro: "I read this board, its data and its period.",
        topic: "About this board",
        questions: ["Where does my money go?"],
      }),
    );

    expect(aboutBoard).toMatchObject({ visibility: "private" });
    expect(await startTeamFromNewChat()).toBe("team");
  });
});
