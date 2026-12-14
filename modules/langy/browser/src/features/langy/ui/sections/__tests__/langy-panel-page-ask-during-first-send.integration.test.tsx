/**
 * A page draft or question arriving while a new team chat's first message is still sending.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (ADR-232, decision 10)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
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

/** useChat's status as a tiny store, so the panel sees a send go in flight and settle. */
const engine = vi.hoisted(() => {
  let status = "ready";
  const listeners = new Set<() => void>();
  return {
    read: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next: string) => {
      status = next;
      listeners.forEach((listener) => listener());
    },
  };
});

vi.mock("@ai-sdk/react", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useChat: (options: { transport: ChatTransport<UIMessage> }) => {
      transportRef.current = options.transport;
      const status = useSyncExternalStore(engine.subscribe, engine.read);
      return {
        messages: [],
        sendMessage: chatSend.sendMessage,
        stop: vi.fn(),
        status,
        setMessages: vi.fn(),
        error: undefined,
        clearError: vi.fn(),
        regenerate: vi.fn(),
        resumeStream: vi.fn(),
      };
    },
  };
});

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: true, isLoading: false }),
}));

/** A private chat of the person's own, there to be opened from Recent chats. */
const OTHER_CHAT = vi.hoisted(() => ({
  id: "chat-b",
  title: "Explain trace filters",
  isShared: false,
  isOwn: true,
  origin: "interactive" as const,
  visibility: "private" as const,
  access: "open" as const,
  messageCount: 4,
  lastActivityAtMs: 1_765_000_000_000,
}));

/** Team is on offer and the project has no team conversation yet, so Langy opens a new chat. */
const TEAM_ACCESS = vi.hoisted(() => ({
  data: {
    canTeam: true,
    members: [{ userId: "user-1", name: "Ana Lima", image: null }],
    membersTruncated: false,
    latestTeamConversationId: null,
  },
  isSuccess: true,
  isError: false,
}));

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, withFallback, modelProviderRouter } =
    await import("../../../__tests__/support/langy-api-mock.ts");

  const trpcUtils = createTrpcUtils({
    client: {
      langy: {
        createConversation: {
          mutate: (input: unknown) =>
            serve({ path: "createConversation", input: input as TurnInput }),
        },
        continueConversation: {
          mutate: (input: unknown) =>
            serve({ path: "continueConversation", input: input as TurnInput }),
        },
        stopTurn: { mutate: (input: unknown) => recordStop(input as StopInput) },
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
            data: { pages: [{ items: [OTHER_CHAT], nextCursor: null }] },
            fetchNextPage: () => Promise.resolve(),
            hasNextPage: false,
            isFetchingNextPage: false,
          }),
        },
        teamAccess: { useQuery: () => TEAM_ACCESS },
        detail: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
            if (options?.enabled === false) return { ...idleQuery(), isFetched: false };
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
        stopTurn: {
          useMutation: () => ({
            mutateAsync: (input: unknown) => recordStop(input as StopInput),
          }),
        },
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

/** A Member of a team project. */
class TeamMemberHost extends LangyHostApi {
  project() {
    return { id: "project-support", slug: "support", name: "support" };
  }
  organization() {
    return { id: "org-1" };
  }
  team(): LangyHostTeam {
    return { id: "team-1", isPersonal: false, members: [{ userId: "user-1" }] };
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
    return { params: {}, query: {}, pathname: "/support/traces" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}

type TurnPath = "createConversation" | "continueConversation";
type StopInput = { projectId: string; conversationId: string; turnId: string };
type TurnInput = {
  visibility?: string;
  conversationId?: string;
  pageContext?: { ref: string }[];
  messages?: unknown[];
};

const OWN = "my own question about agents";
const PAGE_DRAFT = 'Follow up on the insight "Costs doubled": ';
const PAGE_QUESTION = "Why did costs double?";
const FOLLOW_UP = "And what about last week?";
const QUEUED = "and the agents in the support project too";
const ASKED_FROM = "dashboard:board-costs";
const COSTS_CONTEXT = {
  kind: "dashboard",
  ref: "board-costs",
  label: "Costs",
  key: "dashboard:board-costs",
} as const;
/** The person's own first message is the first create, so its team chat is conv-1. */
const TEAM_CHAT = "conv-1";

/** The fake server: every create mints its own id and remembers what it was created as. */
const server = {
  seq: 0,
  createdAs: new Map<string, string>(),
  holds: {} as Partial<Record<TurnPath, Promise<void>>>,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  stops: [] as StopInput[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  if (isCreate) server.createdAs.set(id, input.visibility ?? "(none)");
  server.log.push({ path, input, conversationId: id });
  const hold = server.holds[path];
  server.holds = { ...server.holds, [path]: undefined };
  if (hold) await hold;
  return { conversationId: id, turnId: isCreate ? `turn-${id}` : `turn-${++server.seq}` };
}

function recordStop(input: StopInput) {
  server.stops.push(input);
  return Promise.resolve({ ok: true });
}

/** Holds the next request on `path` until the returned release runs, as a cold server does. */
function holdNext(path: TurnPath): () => void {
  let release!: () => void;
  server.holds[path] = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

/** Every request whose messages carry `text`. */
function requestsCarrying(text: string) {
  return server.log.filter(({ input }) => JSON.stringify(input.messages ?? []).includes(text));
}

let messageSeq = 0;
/** The engine forwards a send to the panel's real transport, with useChat's status around it. */
function sendThroughTransport() {
  chatSend.sendMessage.mockImplementation(async (message: { parts: unknown[] }) => {
    engine.set("submitted");
    try {
      await transportRef.current!.sendMessages({
        trigger: "submit-message",
        chatId: "chat-1",
        messageId: undefined,
        abortSignal: undefined,
        messages: [{ id: `message-${++messageSeq}`, role: "user", parts: message.parts as never }],
      });
      engine.set("streaming");
    } catch (error) {
      engine.set("ready");
      throw error;
    }
  });
}

/** The running turn's stream ends, as `settleTurnStream` and useChat do. */
async function finishTurn() {
  await act(async () => {
    const store = useLangyStore.getState();
    store.settleTurn(store.activeTurnId);
    engine.set("ready");
  });
}

function carriesPage(input: TurnInput): boolean {
  const text = JSON.stringify(input.messages ?? []);
  return (
    (input.pageContext ?? []).some(({ ref }) => ref === COSTS_CONTEXT.ref) ||
    text.includes("Costs doubled") ||
    text.includes(PAGE_QUESTION) ||
    text.includes(FOLLOW_UP)
  );
}

/** Every request, labelled with the kind of conversation it lands in. */
function ledger() {
  return server.log.map(({ path, input, conversationId }) => ({
    path,
    conversationId,
    landsIn:
      path === "createConversation"
        ? (input.visibility ?? "(none)")
        : (server.createdAs.get(conversationId) ?? "(unknown)"),
    carriesPage: carriesPage(input),
  }));
}

/** ADR-232 d10: every create and continue carrying the page's words or context is private. */
function expectPageContentOnlyInPrivate() {
  const pageRequests = ledger().filter((row) => row.carriesPage);
  expect(pageRequests.length).toBeGreaterThan(0);
  expect(pageRequests.filter((row) => row.landsIn !== "private")).toEqual([]);
}

/** Opened before Recent chats lists it, so only what this tab sent it as can mark it. */
async function expectTeamChatWearsTeamMarker() {
  expect(server.createdAs.get(TEAM_CHAT)).toBe("team");
  act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
  expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
}

const teamMarker = () => screen.queryByRole("button", { name: /^Team/ });

function renderPanel() {
  return render(<LangySidecar />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <DesignSystemProvider forcedTheme="light">
        <LangyHostProvider value={new TeamMemberHost()}>
          <LangyProvider>{children}</LangyProvider>
        </LangyHostProvider>
      </DesignSystemProvider>
    ),
  });
}

async function typeAndSend({
  user,
  text,
}: {
  user: ReturnType<typeof userEvent.setup>;
  text: string;
}) {
  const box = await screen.findByRole("textbox");
  await user.click(box);
  if (text) await user.type(box, text);
  await user.keyboard("{Enter}");
}

/** Langy opens on a new chat, which is team by default where team is on offer. */
async function openNewTeamChat() {
  renderPanel();
  await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
  expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
}

/** A new team chat whose first message, the person's own, is sent and waits for its id. */
async function sendOwnFirstMessageAndHold({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  await openNewTeamChat();
  const release = holdNext("createConversation");
  await typeAndSend({ user, text: OWN });
  await waitFor(() => expect(server.log).toHaveLength(1));
  return release;
}

/** What the person queued behind a send waits with `conversationId`, for Send now. */
function expectQueuedHeldWith(conversationId: string) {
  const queue = useLangyMessageQueue.getState();
  expect(queue.messages.map((queued) => [queued.conversationId, queued.text])).toEqual([
    [conversationId, QUEUED],
  ]);
  expect(queue.held[conversationId]).toBe(true);
}

/** The held request answers with its ids; the engine settles once that send is done. */
async function landHeldIds(release: () => void) {
  await act(async () => release());
  await waitFor(() => expect(engine.read()).toBe("streaming"));
  await finishTurn();
}

function seedPageDraft(ask: ReturnType<typeof createLangyAsk>) {
  act(() => {
    ask.ask({ draft: PAGE_DRAFT, about: { ref: COSTS_CONTEXT.ref }, context: [COSTS_CONTEXT] });
    ask.onScreen({ ref: COSTS_CONTEXT.ref });
  });
}

beforeEach(() => {
  server.seq = 0;
  server.createdAs = new Map();
  server.createdAs.set(OTHER_CHAT.id, "private");
  server.holds = {};
  server.log = [];
  server.stops = [];
  useLangyMessageQueue.getState().clear();
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  sendThroughTransport();
  engine.set("ready");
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
    unconfirmedConversations: {},
    startedVisibility: {},
    turnPhase: "idle",
  });
});

afterEach(() => {
  cleanup();
});

describe("given a team member's first message in a new team chat is still sending", () => {
  describe("when a page writes a draft for them and they send it once the id arrives", () => {
    /** @scenario A page draft arriving while the first message sends starts its own private chat */
    it("puts the draft in a new private chat; the team chat keeps its Team marker", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      seedPageDraft(createLangyAsk());
      await landHeldIds(release);
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when a page asks a question", () => {
    /** @scenario A page question asked while the first message sends starts its own private chat */
    it("asks in a new private chat the page follows; the team chat keeps its marker", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      act(() =>
        createLangyAsk().ask({
          question: PAGE_QUESTION,
          context: [COSTS_CONTEXT],
          askedFrom: ASKED_FROM,
        }),
      );
      await landHeldIds(release);

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      expect(useLangyStore.getState().activeConversationId).toBe("conv-2");
      expect(useLangyStore.getState().askOrigin?.conversationId).toBe("conv-2");
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when that page then asks a follow-up", () => {
    /** @scenario A follow-up from that page goes on in the page's own private chat */
    it("sends the follow-up into the page's private chat, never the team chat", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      const ask = createLangyAsk();

      act(() => ask.ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      await landHeldIds(release);
      await waitFor(() => expect(server.log).toHaveLength(2));
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      await finishTurn();
      act(() => ask.ask({ question: FOLLOW_UP, askedFrom: ASKED_FROM }));

      await waitFor(() => expect(server.log).toHaveLength(3));
      expect(ledger()[2]).toMatchObject({ path: "continueConversation", conversationId: "conv-2" });
      expectPageContentOnlyInPrivate();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when a page writes a draft for them and the team chat's id arrives", () => {
    /** @scenario A team conversation left by a page's new chat keeps its Team marker */
    it("shows the page's new chat with no Team marker and the team chat with one", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      seedPageDraft(createLangyAsk());
      await landHeldIds(release);

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
      expect(teamMarker()).toBeNull();
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when they queue another message and a page then writes a draft", () => {
    /** @scenario A message queued behind a first message stays with that message's chat */
    it("keeps the queued message held with the team chat; the draft goes private", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await typeAndSend({ user, text: QUEUED });

      seedPageDraft(createLangyAsk());
      await landHeldIds(release);
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expectQueuedHeldWith(TEAM_CHAT);
      expectPageContentOnlyInPrivate();
    });
  });

  describe("when they queue another message and click New chat", () => {
    /** @scenario New chat while a first message sends stays on the new chat */
    it("stays on the new chat, sends nothing, and the team chat keeps its queue", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await typeAndSend({ user, text: QUEUED });

      await user.click(await screen.findByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await landHeldIds(release);

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(server.log).toHaveLength(1);
      expectQueuedHeldWith(TEAM_CHAT);
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when they open another chat and a page writes a draft there", () => {
    /** @scenario A chat opened while a first message sends stays open when its id arrives */
    it("stays on the chat they opened, and the draft goes on in that private chat", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      // As picking it in Recent chats does.
      act(() => useLangyStore.getState().selectConversation(OTHER_CHAT.id));
      seedPageDraft(createLangyAsk());
      await landHeldIds(release);
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT.id);
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(server.log[1]).toMatchObject({ conversationId: OTHER_CHAT.id });
      expectPageContentOnlyInPrivate();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when the panel moves to another project and back, then a page asks", () => {
    /** @scenario Moving away and back while a first message sends keeps page questions private */
    it("asks the page question in a new private chat, not the team chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      await user.click(await screen.findByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      const release = holdNext("createConversation");
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));

      act(() => useLangyStore.getState().resetForProject("project-elsewhere"));
      act(() => useLangyStore.getState().resetForProject("project-support"));
      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      await landHeldIds(release);

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      expect(useLangyStore.getState().activeConversationId).not.toBe(TEAM_CHAT);
    });
  });

  describe("when the first message is sent again by a retry and a page writes a draft", () => {
    /** @scenario A retried first message leaves a page draft to its own private chat */
    it("sends the draft into a new private chat, not the team chat being retried", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const release = holdNext("createConversation");
      let retry: Promise<unknown> = Promise.resolve();
      // A retry re-drives the send through the transport, as `regenerate` does: no beginSend.
      act(() => {
        retry = transportRef.current!.sendMessages({
          trigger: "regenerate-message",
          chatId: "chat-1",
          messageId: undefined,
          abortSignal: undefined,
          messages: [{ id: "message-retry", role: "user", parts: [{ type: "text", text: OWN }] }],
        });
      });
      await waitFor(() => expect(server.log).toHaveLength(1));

      seedPageDraft(createLangyAsk());
      await act(async () => {
        release();
        await retry;
      });
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when they press Stop before the id arrives and a page then writes a draft", () => {
    /** @scenario A Stop asked before the id arrives still stops the turn a page left */
    it("stops the team chat's turn once its id arrives; the panel stays put", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      // As Stop does while the send has no turn id to name yet.
      act(() => useLangyStore.getState().requestStop({ dispatched: false }));
      seedPageDraft(createLangyAsk());
      await landHeldIds(release);

      await waitFor(() => expect(server.stops).toHaveLength(1));
      expect(server.stops[0]).toMatchObject({ conversationId: TEAM_CHAT, turnId: "turn-conv-1" });
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
    });
  });

  describe("when the pick changes to private before the id arrives", () => {
    /** @scenario A team first message keeps its Team marker when the pick changes before its id */
    it("opens the team chat with its Team marker, as it was sent", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      act(() => useLangyStore.getState().setDraftVisibility("private"));
      await landHeldIds(release);

      expect(useLangyStore.getState().activeConversationId).toBe(TEAM_CHAT);
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    });
  });
});

describe("given a team member's follow-up in an open team chat is still sending", () => {
  describe("when a page asks a question", () => {
    /** @scenario A page question while a follow-up sends starts its own private chat */
    it("asks in a new private chat the page follows, never the team chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      await finishTurn();
      const release = holdNext("continueConversation");
      await typeAndSend({ user, text: QUEUED });
      await waitFor(() => expect(server.log).toHaveLength(2));

      act(() =>
        createLangyAsk().ask({
          question: PAGE_QUESTION,
          context: [COSTS_CONTEXT],
          askedFrom: ASKED_FROM,
        }),
      );
      await landHeldIds(release);

      await waitFor(() => expect(server.log).toHaveLength(3));
      expect(server.log[2]).toMatchObject({ path: "createConversation" });
      expectPageContentOnlyInPrivate();
      const pageChat = server.log[2]?.conversationId;
      expect(useLangyStore.getState().askOrigin?.conversationId).toBe(pageChat);
    });
  });
});
