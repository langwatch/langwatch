/**
 * Words queued behind a page chat's first send, kept when that chat is left before the send's ids
 * arrive: they go only to that chat, once, wait there for the person, and never send on a failure.
 * @vitest-environment jsdom
 * Spec: modules/langy/specs/langy-queue-while-busy.feature (ADR-232, decision 10)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatTransport, UIMessage } from "ai";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
const chatStop = vi.hoisted(() => vi.fn());
/** The send in flight, as useChat holds its signal: a stop aborts this and nothing else. */
const sendAbort = vi.hoisted(() => ({ current: null as AbortController | null }));

/** useChat's status, messages and error as a tiny store, so the panel sees what a send puts up. */
const engine = vi.hoisted(() => {
  let status = "ready";
  let messages: UIMessage[] = [];
  let error: Error | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    read: () => status,
    readMessages: () => messages,
    readError: () => error,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next: string) => {
      status = next;
      notify();
    },
    setMessages: (next: UIMessage[] | ((current: UIMessage[]) => UIMessage[])) => {
      messages = typeof next === "function" ? next(messages) : next;
      notify();
    },
    setError: (next: Error | undefined) => {
      error = next;
      notify();
    },
  };
});

/** Chat.stop: aborts only while submitted or streaming, sets no status. */
function chatStopLikeUseChat() {
  if (engine.read() !== "submitted" && engine.read() !== "streaming") return;
  sendAbort.current?.abort();
}

vi.mock("@ai-sdk/react", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useChat: (options: { transport: ChatTransport<UIMessage> }) => {
      transportRef.current = options.transport;
      const status = useSyncExternalStore(engine.subscribe, engine.read);
      const messages = useSyncExternalStore(engine.subscribe, engine.readMessages);
      const error = useSyncExternalStore(engine.subscribe, engine.readError);
      return {
        messages,
        sendMessage: chatSend.sendMessage,
        stop: chatStop,
        status,
        setMessages: engine.setMessages,
        error,
        clearError: () => engine.setError(undefined),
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
            data: { pages: [{ items: server.listed, nextCursor: null }] },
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
          useQuery: ({ conversationId }: { conversationId: string }) => {
            const text = server.history[conversationId];
            const data = text
              ? {
                  messages: [
                    {
                      id: `history-${conversationId}`,
                      role: "user" as const,
                      parts: [{ type: "text", text }],
                      createdAtMs: 0,
                    },
                  ],
                  lastError: null,
                  isTurnInFlight: false,
                  inFlightTurnId: null,
                  shouldAskFeedback: false,
                  eventCursor: null,
                  currentTurnId: null,
                }
              : undefined;
            return {
              data,
              isLoading: false,
              isFetching: false,
              isError: false,
              isSuccess: !!data,
              isFetched: !!data,
              isPlaceholderData: false,
            };
          },
        },
        stopTurn: { useMutation: () => ({ mutateAsync: () => Promise.resolve({ ok: true }) }) },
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
import {
  isQueueHeld,
  useLangyMessageQueue,
} from "../../../../composer/behavior/langy-message-queue.store.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import { LangySidecar } from "../langy-panel.tsx";

/** A Member of a team project. */
class TeamMemberHost extends LangyHostApi {
  project() {
    return { id: "project-orchard", slug: "orchard", name: "orchard" };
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
    return { params: {}, query: {}, pathname: "/orchard/traces" };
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
type TurnInput = { visibility?: string; conversationId?: string; messages?: unknown[] };

const OWN = "which prompts got slower this week?";
const PAGE_QUESTION = "Why did latency spike on Tuesday?";
const QUEUED = "and compare it with the week before";
const KICKOFF_BRIEF = "Guided onboarding kickoff. Path: evaluations";
const ASKED_FROM = "dashboard:board-latency";
/** The person's own first message is the first create, so its team chat is conv-1. */
const TEAM_CHAT = "conv-1";
const OTHER_CHAT = "conv-older";
const OTHER_CHAT_TITLE = "Checkout latency";

/** The fake server: every create mints its own id, even while its answer is held. */
const server = {
  seq: 0,
  holdNextCreate: null as Promise<void> | null,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  history: {} as Record<string, string>,
  listed: [] as LangyConversationListItemDto[],
  failedCreates: [] as string[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : null;
  if (isCreate) server.holdNextCreate = null;
  if (hold) {
    await hold.catch((error: unknown) => {
      server.failedCreates.push(id);
      throw error;
    });
  }
  return { conversationId: id, turnId: isCreate ? `turn-${id}` : `turn-${++server.seq}` };
}

/** Holds the next create until the returned release runs, as a cold server does. */
function holdNextCreate(): () => void {
  let release!: () => void;
  server.holdNextCreate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

/** Holds the next create until the returned fail runs, as a send that never gets its ids. */
function failNextCreate(): () => void {
  let fail!: (error: Error) => void;
  server.holdNextCreate = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  return () => fail(new Error("create failed"));
}

const queued = () =>
  useLangyMessageQueue
    .getState()
    .messages.map(({ conversationId, text }) => [conversationId, text]);
const setAside = () => useLangyMessageQueue.getState().behindLeftFirstSend.map(({ text }) => text);
const unsent = () => useLangyMessageQueue.getState().unsent.map(({ text }) => text);
const queueHeldFor = (conversationId: string) =>
  isQueueHeld({ held: useLangyMessageQueue.getState().held, conversationId });
const requestsCarrying = (text: string) =>
  server.log.filter(({ input }) => JSON.stringify(input.messages ?? []).includes(text));

let messageSeq = 0;
/** The engine forwards a send to the panel's real transport, with useChat's status around it. */
function sendThroughTransport() {
  chatSend.sendMessage.mockImplementation(async (message: { parts: unknown[] }) => {
    const sent: UIMessage = {
      id: `message-${++messageSeq}`,
      role: "user",
      parts: message.parts as UIMessage["parts"],
    };
    engine.setMessages((current) => [...current, sent]);
    engine.setError(undefined);
    const controller = new AbortController();
    sendAbort.current = controller;
    engine.set("submitted");
    try {
      await transportRef.current!.sendMessages({
        trigger: "submit-message",
        chatId: "chat-1",
        messageId: undefined,
        abortSignal: controller.signal,
        messages: [sent],
      });
      engine.set("streaming");
      controller.signal.addEventListener("abort", () => engine.set("ready"), { once: true });
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        engine.set("ready");
        return;
      }
      engine.setError(error as Error);
      engine.set("error");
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

/** A send this tab no longer shows ends on an empty stream, which useChat finishes as ready. */
async function emptyStreamEnds() {
  await waitFor(() => expect(engine.read()).toBe("streaming"));
  act(() => engine.set("ready"));
}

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
  await user.type(box, text);
  await user.keyboard("{Enter}");
}

type Outcome = "lands" | "fails";

/**
 * The team chat's first send waits; New chat ends this tab's wait for it and a page asks there.
 * That question's create, the page chat's own first send, waits too, with words queued behind it.
 */
async function pageChatWaitsWithWordsQueued({
  user,
  outcome,
}: {
  user: ReturnType<typeof userEvent.setup>;
  outcome: Outcome;
}) {
  renderPanel();
  await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
  const answerTeamSend = holdNextCreate();
  await typeAndSend({ user, text: OWN });
  await waitFor(() => expect(requestsCarrying(OWN)).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
  await waitFor(() => expect(engine.read()).toBe("ready"));

  const answerPageSend = outcome === "lands" ? holdNextCreate() : failNextCreate();
  act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
  await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
  const pageChat = requestsCarrying(PAGE_QUESTION)[0]!.conversationId;
  await typeAndSend({ user, text: QUEUED });
  await waitFor(() => expect(queued()).toEqual([[null, QUEUED]]));
  // The page chat's own send is the one waiting, while the team send it left waits too.
  expect(useLangyStore.getState().pageChatFirstSendId).not.toBeNull();
  return { answerTeamSend, answerPageSend, pageChat };
}

function listIdleOtherChat() {
  server.listed = [
    {
      id: OTHER_CHAT,
      title: OTHER_CHAT_TITLE,
      isShared: false,
      isOwn: true,
      origin: "interactive",
      visibility: "private",
      access: "open",
      messageCount: 2,
      lastActivityAtMs: Date.now(),
    },
  ];
  server.history[OTHER_CHAT] = "an earlier question about checkout";
}

type Leave = "Recent chats" | "a guided kickoff";

type User = ReturnType<typeof userEvent.setup>;

/**
 * Each way out of the page chat to the older chat: picked from Recent chats, or opened by a
 * kickoff. Recent chats stops the page chat's stream as it opens; a kickoff leaves it running,
 * then runs its own turn in the older chat once the page chat's send ends.
 */
const leaves: Record<
  Leave,
  { leave: (user: User) => Promise<void>; afterPageSend: () => Promise<void> }
> = {
  "Recent chats": {
    leave: async (user) => {
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      );
      // The pick stops this tab's stream of the page chat's send, which useChat ends as ready.
      await waitFor(() => expect(engine.read()).toBe("ready"));
    },
    afterPageSend: () => Promise.resolve(),
  },
  "a guided kickoff": {
    leave: () => {
      act(() =>
        useLangyStore
          .getState()
          .queueGuidedKickoff({ brief: KICKOFF_BRIEF, conversationId: OTHER_CHAT }),
      );
      return Promise.resolve();
    },
    afterPageSend: async () => {
      await emptyStreamEnds();
      await waitFor(() => expect(requestsCarrying(KICKOFF_BRIEF)).toHaveLength(1));
      await waitFor(() => expect(useLangyStore.getState().activeTurnId).not.toBeNull());
      await finishTurn();
    },
  },
};

/** How the page chat's create settles: its ids land, or the create fails. */
const pageChatSettles: Record<Outcome, (pageChat: string) => Promise<void>> = {
  lands: (pageChat) =>
    waitFor(() => expect(useLangyStore.getState().unconfirmedConversations[pageChat]).toBe(true)),
  fails: (pageChat) => waitFor(() => expect(server.failedCreates).toContain(pageChat)),
};

/** Leaves the page chat for the older chat the way the row says. */
async function leavePageChat({ user, leave }: { user: User; leave: Leave }) {
  listIdleOtherChat();
  await leaves[leave].leave(user);
  await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
}

/** The page chat's send ends; a kickoff's own turn then runs in the older chat, and ends. */
async function pageSendEnds({
  leave,
  answerPageSend,
  pageChat,
  outcome,
}: {
  leave: Leave;
  answerPageSend: () => void;
  pageChat: string;
  outcome: Outcome;
}) {
  await act(async () => answerPageSend());
  await pageChatSettles[outcome](pageChat);
  await leaves[leave].afterPageSend();
}

/** The team send's ids land too: its chat is noted, and nothing of the page chat goes there. */
async function teamSendLands(answerTeamSend: () => void) {
  await act(async () => answerTeamSend());
  await waitFor(() =>
    expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
  );
}

function resetWorld() {
  server.seq = 0;
  server.holdNextCreate = null;
  server.log = [];
  server.history = {};
  server.listed = [];
  server.failedCreates = [];
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  chatStop.mockReset();
  chatStop.mockImplementation(chatStopLikeUseChat);
  sendThroughTransport();
  engine.set("ready");
  engine.setMessages([]);
  engine.setError(undefined);
  window.localStorage.clear();
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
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
    awaitingFirstSend: null,
    pageChatFirstSendId: null,
    pendingPrompt: null,
    pendingPromptContinues: false,
    pendingKickoff: null,
    askOrigin: null,
  });
}

// The file's first render pays for styles, menus and popovers once; warmed here, outside any test.
beforeAll(async () => {
  resetWorld();
  const user = userEvent.setup({ delay: null });
  renderPanel();
  await waitFor(() => {
    if (useLangyStore.getState().awaitingOpeningChoice)
      throw new Error("opening choice still pending");
  });
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  cleanup();
});

beforeEach(resetWorld);

afterEach(() => {
  cleanup();
});

describe("given a page chat's first send waits for its ids, with words queued behind it", () => {
  describe.each<{ leave: Leave }>([{ leave: "Recent chats" }, { leave: "a guided kickoff" }])(
    "when the person leaves it through $leave",
    ({ leave }) => {
      /** @scenario "Words queued in a page chat left while its first send waits stay with that chat" */
      it("keeps the words for the page chat alone, waiting there on return, and sends them once into it", async () => {
        const user = userEvent.setup({ delay: null });
        const sends = await pageChatWaitsWithWordsQueued({ user, outcome: "lands" });
        await leavePageChat({ user, leave });

        // Kept with the page chat's send: nothing of them in the older chat.
        expect(queued()).toEqual([]);
        expect(setAside()).toEqual([QUEUED]);
        expect(screen.queryByText(QUEUED)).not.toBeInTheDocument();

        await pageSendEnds({ leave, outcome: "lands", ...sends });
        await teamSendLands(sends.answerTeamSend);

        // (a) The ids landing sends nothing: the words wait in the page chat's queue, held.
        expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
        expect(requestsCarrying(QUEUED)).toEqual([]);
        expect(queued()).toEqual([[sends.pageChat, QUEUED]]);
        expect(queueHeldFor(sends.pageChat)).toBe(true);
        expect(setAside()).toEqual([]);
        expect(screen.queryByText(QUEUED)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();

        // (b) On return the words wait in the page chat BEFORE they are sent, for Send now.
        server.history[sends.pageChat] = PAGE_QUESTION;
        act(() => useLangyStore.getState().selectConversation(sends.pageChat));
        expect(await screen.findByText(QUEUED)).toBeInTheDocument();
        const sendNow = await screen.findByRole("button", { name: "Send now" });
        expect(sendNow).toBeEnabled();
        expect(requestsCarrying(QUEUED)).toEqual([]);

        // (a) Send now sends them once, into the page chat only, and never again after.
        await user.click(sendNow);
        await waitFor(() =>
          expect(requestsCarrying(QUEUED)).toEqual([
            expect.objectContaining({
              path: "continueConversation",
              conversationId: sends.pageChat,
            }),
          ]),
        );
        await finishTurn();
        expect(requestsCarrying(QUEUED)).toHaveLength(1);
        expect(queued()).toEqual([]);
      });

      /** @scenario "Words queued in a left page chat whose first send fails are never sent by themselves" */
      it("shows the words as not sent, as text, and never sends them when the page chat's send fails", async () => {
        const user = userEvent.setup({ delay: null });
        const sends = await pageChatWaitsWithWordsQueued({ user, outcome: "fails" });
        await leavePageChat({ user, leave });
        expect(setAside()).toEqual([QUEUED]);

        await pageSendEnds({ leave, outcome: "fails", ...sends });

        // (b) The failed create named no chat to return to: they wait, not sent, where they are.
        await waitFor(() => expect(unsent()).toEqual([PAGE_QUESTION, QUEUED]));
        expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
        expect(screen.getByText(QUEUED)).toBeInTheDocument();
        expect(screen.getByText(/These weren't sent/)).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "Copy the unsent messages" }),
        ).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
        expect(queued()).toEqual([]);
        expect(setAside()).toEqual([]);

        // (c) Nothing sends them by itself, even once the team send lands and the panel is idle.
        await teamSendLands(sends.answerTeamSend);
        expect(requestsCarrying(QUEUED)).toEqual([]);
        expect(useLangyStore.getState().draft).not.toContain(QUEUED);
        expect(unsent()).toEqual([PAGE_QUESTION, QUEUED]);
        expect(screen.getByText(QUEUED)).toBeInTheDocument();
      });
    },
  );
});
