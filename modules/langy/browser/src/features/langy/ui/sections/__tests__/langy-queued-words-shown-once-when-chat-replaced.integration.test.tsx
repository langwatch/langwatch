/**
 * Queued words belong to the chat they were typed in and to the send they wait behind. However
 * that chat is left or replaced, they are never sent in another chat and never dropped unseen.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (ADR-232, decision 10)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
const chatStop = vi.hoisted(() => vi.fn());
/** The send in flight, as useChat holds its signal: a stop aborts this and nothing else. */
const sendAbort = vi.hoisted(() => ({ current: null as AbortController | null }));

/** The project the host is in; a test moves the panel by changing it and rendering again. */
const hostProject = vi.hoisted(() => ({
  current: { id: "project-support", slug: "support", name: "support" },
}));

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
                  isTurnInFlight: conversationId in server.inFlight,
                  inFlightTurnId: server.inFlight[conversationId] ?? null,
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
        stopTurn: {
          useMutation: () => ({
            mutateAsync: (input: unknown) => {
              server.stops.push(input as StopInput);
              return Promise.resolve({ ok: true });
            },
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
import { useLangyComposerImages } from "../../../../composer/behavior/langy-composer-images.store.ts";
import {
  isQueueHeld,
  useLangyMessageQueue,
} from "../../../../composer/behavior/langy-message-queue.store.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import { useLangyDeletedConversationsStore } from "../../../behavior/stores/langy-deleted-conversations.store.ts";
import { LangySidecar } from "../langy-panel.tsx";

/** A Member of a team project. */
class TeamMemberHost extends LangyHostApi {
  project() {
    return hostProject.current;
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
    return { params: {}, query: {}, pathname: `/${hostProject.current.slug}/traces` };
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
type TurnInput = { visibility?: string; conversationId?: string; messages?: unknown[] };

const OWN = "my own question about agents";
const PAGE_DRAFT = 'Follow up on the insight "Costs doubled": ';
/** What every request carrying the page's draft holds. */
const PAGE_WORDS = "Costs doubled";
const PAGE_QUESTION = "Why did costs double?";
const QUEUED = "and the agents in the support project too";
const TYPED = "half a thought of my own";
const FIRST_IN_CHAT = "how many refunds were triaged?";
const SECOND_IN_CHAT = "and how many were reopened?";
const KICKOFF_BRIEF = "Guided onboarding kickoff. Path: llmops";
const ASKED_FROM = "dashboard:board-costs";
const COSTS_CONTEXT = {
  kind: "dashboard",
  ref: "board-costs",
  label: "Costs",
  key: "dashboard:board-costs",
} as const;
/** The person's own first message is the first create, so its team chat is conv-1. */
const TEAM_CHAT = "conv-1";
const OTHER_CHAT = "conv-other";
const OTHER_CHAT_TITLE = "Refund triage";
const THIRD_CHAT = "conv-third";
const THIRD_CHAT_TITLE = "Latency review";

/** The fake server: every create mints its own id, even while its answer is held. */
const server = {
  seq: 0,
  holdNextCreate: null as Promise<void> | null,
  holdNextContinue: null as Promise<void> | null,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  stops: [] as StopInput[],
  history: {} as Record<string, string>,
  inFlight: {} as Record<string, string | null>,
  listed: [] as LangyConversationListItemDto[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : server.holdNextContinue;
  if (isCreate) server.holdNextCreate = null;
  else server.holdNextContinue = null;
  if (hold) await hold;
  return { conversationId: id, turnId: isCreate ? `turn-${id}` : `turn-${++server.seq}` };
}

/** Holds the next request of `path` until the returned release runs, or fail rejects it. */
function holdNext({ path }: { path: TurnPath }) {
  let release!: () => void;
  let reject!: (error: Error) => void;
  const held = new Promise<void>((resolve, rejectHeld) => {
    release = resolve;
    reject = rejectHeld;
  });
  if (path === "createConversation") server.holdNextCreate = held;
  else server.holdNextContinue = held;
  return { release: () => release(), fail: () => reject(new Error(`${path} failed`)) };
}

const queued = () =>
  useLangyMessageQueue
    .getState()
    .messages.map(({ conversationId, text }) => [conversationId, text]);
const unsent = () => useLangyMessageQueue.getState().unsent.map(({ text }) => text);
const queueHeldFor = (conversationId: string | null) =>
  isQueueHeld({ held: useLangyMessageQueue.getState().held, conversationId });
const requestsCarrying = (text: string) =>
  server.log.filter(({ input }) => JSON.stringify(input.messages ?? []).includes(text));
const stopsOf = (turnId: string) => server.stops.filter((stop) => stop.turnId === turnId);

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

function wrapper({ children }: { children: ReactNode }) {
  return (
    <DesignSystemProvider forcedTheme="light">
      <LangyHostProvider value={new TeamMemberHost()}>
        <LangyProvider>{children}</LangyProvider>
      </LangyHostProvider>
    </DesignSystemProvider>
  );
}

async function renderPanel() {
  const rendered = render(<LangySidecar />, { wrapper });
  await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
  return rendered;
}

type User = ReturnType<typeof userEvent.setup>;

async function typeAndSend({ user, text }: { user: User; text: string }) {
  const box = await screen.findByRole("textbox");
  await user.click(box);
  if (text) await user.type(box, text);
  await user.keyboard("{Enter}");
}

function seedPageDraft() {
  const ask = createLangyAsk();
  act(() => {
    ask.ask({ draft: PAGE_DRAFT, about: { ref: COSTS_CONTEXT.ref }, context: [COSTS_CONTEXT] });
    ask.onScreen({ ref: COSTS_CONTEXT.ref });
  });
}

/** A new team chat whose first message, the person's own, is sent and waits for its id. */
async function sendOwnFirstMessageAndHold({ user }: { user: User }) {
  await renderPanel();
  const teamSend = holdNext({ path: "createConversation" });
  await typeAndSend({ user, text: OWN });
  await waitFor(() => expect(requestsCarrying(OWN)).toHaveLength(1));
  return teamSend;
}

/** A page's draft takes over the waiting first send's chat, and they send it: it queues there. */
async function sendPageDraftBehindFirstSend({ user }: { user: User }) {
  seedPageDraft();
  await typeAndSend({ user, text: "" });
  await waitFor(() => expect(queued()).toEqual([[null, expect.stringContaining(PAGE_WORDS)]]));
}

/** Stop while the first send still waits: nothing tells them yet that the words were not sent. */
async function pressStopWhileFirstSendWaits({ user }: { user: User }) {
  await user.click(await screen.findByRole("button", { name: "Stop" }));
  expect(server.stops).toEqual([]);
}

/**
 * Stop is not a not-sent notice: before the leave, nothing on screen says the words went
 * nowhere.
 */
function expectNoNotSentNoticeYet() {
  expect(screen.queryByText(/wasn't sent|weren't sent/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Copy the/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
}

function listChat({
  id,
  title,
  running,
}: {
  id: string;
  title: string;
  running: boolean;
}): LangyConversationListItemDto {
  server.history[id] = `an earlier question in ${title}`;
  if (running) server.inFlight[id] = `turn-${id}-running`;
  else delete server.inFlight[id];
  return {
    id,
    title,
    isShared: false,
    isOwn: true,
    origin: "interactive",
    visibility: "private",
    access: "open",
    messageCount: 2,
    lastActivityAtMs: Date.now(),
  };
}

async function pickFromRecentChats({ user, title }: { user: User; title: string }) {
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${title}`) }));
}

type Leave = "Recent chats" | "New chat" | "a link";

/** Each way out of the page's chat to another chat, the panel already on screen. */
const leaves: Record<Leave, (user: User) => Promise<void>> = {
  "Recent chats": async (user) => {
    server.listed = [listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: false })];
    await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
    await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
  },
  "New chat": async (user) => {
    const epoch = useLangyStore.getState().conversationEpoch;
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
    await waitFor(() => expect(useLangyStore.getState().conversationEpoch).toBeGreaterThan(epoch));
  },
  "a link": async () => {
    server.listed = [listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: false })];
    act(() => useLangyStore.getState().selectConversation(OTHER_CHAT));
    await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
  },
};

/** The page's words show once where the person is, as not sent, with Copy and no Send now. */
async function expectPageWordsShownOnceAsNotSent() {
  await waitFor(() => expect(unsent()).toEqual([expect.stringContaining(PAGE_WORDS)]));
  expect(screen.getAllByText(new RegExp(PAGE_WORDS))).toHaveLength(1);
  expect(screen.getByText(/This wasn't sent/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
  expect(queued()).toEqual([]);
}

type Replace = "the command bar" | "a guided kickoff";

/** A new chat replaces the one on screen without its id changing: null stays null. */
const replaces: Record<Replace, () => void> = {
  "the command bar": () =>
    act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM })),
  "a guided kickoff": () =>
    act(() => useLangyStore.getState().queueGuidedKickoff({ brief: KICKOFF_BRIEF })),
};
const replacingWords: Record<Replace, string> = {
  "the command bar": PAGE_QUESTION,
  "a guided kickoff": KICKOFF_BRIEF,
};

/** The replacing chat's own message goes out, gets its ids and its answer ends. */
async function replacingChatAnswers({ replace }: { replace: Replace }) {
  await waitFor(() => expect(requestsCarrying(replacingWords[replace])).toHaveLength(1));
  const chat = requestsCarrying(replacingWords[replace])[0]!.conversationId;
  await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(chat));
  await waitFor(() => expect(useLangyStore.getState().activeTurnId).not.toBeNull());
  await finishTurn();
  return chat;
}

beforeEach(() => {
  server.seq = 0;
  server.holdNextCreate = null;
  server.holdNextContinue = null;
  server.log = [];
  server.stops = [];
  server.history = {};
  server.inFlight = {};
  server.listed = [];
  hostProject.current = { id: "project-support", slug: "support", name: "support" };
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
  useLangyComposerImages.setState({ images: [], lastSent: [] });
  useLangyDeletedConversationsStore.setState({ ids: new Set<string>() });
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
    activeTurnId: null,
    stopPending: false,
    awaitingFirstSend: null,
    pageChatFirstSendId: null,
    leftTurnToStop: null,
    pendingPrompt: null,
    pendingPromptContinues: false,
    pendingKickoff: null,
    askOrigin: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("given a team chat's first send waits and a page's chat has queued words behind it", () => {
  describe.each<{ leave: Leave }>([
    { leave: "Recent chats" },
    { leave: "New chat" },
    { leave: "a link" },
  ])("when they press Stop and then leave the page's chat through $leave", ({ leave }) => {
    /** @scenario "Words sent in a page's chat and then stopped show as not sent in the chat opened next" */
    it(`shows the page's words once as not sent after leaving through ${leave}, and never sends them`, async () => {
      // review 6507567435, stopped-page-chat-words-dropped
      const user = userEvent.setup();
      const teamSend = await sendOwnFirstMessageAndHold({ user });
      await sendPageDraftBehindFirstSend({ user });
      await pressStopWhileFirstSendWaits({ user });
      expectNoNotSentNoticeYet();

      await leaves[leave](user);
      await expectPageWordsShownOnceAsNotSent();

      await act(async () => teamSend.release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(requestsCarrying(PAGE_WORDS)).toEqual([]);
      expect(unsent()).toEqual([expect.stringContaining(PAGE_WORDS)]);
    });
  });

  describe("when they press Stop before the page's draft, send the draft, then open another chat", () => {
    /** @scenario "A Stop pressed before a page's draft never drops the words sent in the page's chat" */
    it("shows the page's words once as not sent in the chat opened, and never sends them", async () => {
      // review 6507567435, stopped-page-chat-words-dropped (Stop before the draft)
      const user = userEvent.setup();
      const teamSend = await sendOwnFirstMessageAndHold({ user });
      await pressStopWhileFirstSendWaits({ user });
      await sendPageDraftBehindFirstSend({ user });
      expectNoNotSentNoticeYet();

      await leaves["Recent chats"](user);
      await expectPageWordsShownOnceAsNotSent();

      await act(async () => teamSend.release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(requestsCarrying(PAGE_WORDS)).toEqual([]);
    });
  });

  describe.each<{ replace: Replace }>([
    { replace: "the command bar" },
    { replace: "a guided kickoff" },
  ])("when $replace replaces the page's chat", ({ replace }) => {
    /** @scenario "Words sent in a page's chat never go to the chat a question or a guided kickoff opens next" */
    it(`never sends the page's words in the chat ${replace} opens, and shows them once as not sent there`, async () => {
      // review 6507567435, page-chat-words-join-next-ask
      const user = userEvent.setup();
      const teamSend = await sendOwnFirstMessageAndHold({ user });
      await sendPageDraftBehindFirstSend({ user });

      replaces[replace]();
      expect(queued()).toEqual([]);
      await act(async () => teamSend.release());
      // The left team send is not shown here: it ends on an empty stream, which useChat ends.
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      act(() => engine.set("ready"));
      await replacingChatAnswers({ replace });
      await waitFor(() => expect(engine.read()).toBe("ready"));

      expect(requestsCarrying(PAGE_WORDS)).toEqual([]);
      await expectPageWordsShownOnceAsNotSent();
    });
  });
});

describe("given a new chat's first message failed and the words queued behind it show as not sent", () => {
  describe.each<{ replace: Replace }>([
    { replace: "the command bar" },
    { replace: "a guided kickoff" },
  ])("when $replace starts a new chat", ({ replace }) => {
    /** @scenario "Words left after a failed first message never move into the chat a question or a kickoff opens" */
    it(`keeps those words out of the chat ${replace} opens: no queue, no Send now, never sent`, async () => {
      const user = userEvent.setup();
      await renderPanel();
      const firstSend = holdNext({ path: "createConversation" });
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(requestsCarrying(OWN)).toHaveLength(1));
      await typeAndSend({ user, text: QUEUED });
      await waitFor(() => expect(queued()).toEqual([[null, QUEUED]]));
      await act(async () => firstSend.fail());
      await waitFor(() => expect(engine.read()).toBe("error"));
      expect(await screen.findByText(/this wasn't sent/)).toBeInTheDocument();

      replaces[replace]();
      await replacingChatAnswers({ replace });

      expect(queued()).toEqual([]);
      expect(queueHeldFor(useLangyStore.getState().activeConversationId)).toBe(false);
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(requestsCarrying(QUEUED)).toEqual([]);
    });
  });
});

describe("given an older team first send a page left still waits", () => {
  describe("when they press Stop on a new team chat's first send and a page then writes a draft", () => {
    /** @scenario "A Stop pressed for a second new chat's first message survives a page draft while an older one waits" */
    it("stops the second chat's turn once its id arrives, and leaves the older send's turn running", async () => {
      // review 6507567435, stop-lost-behind-older-send
      const user = userEvent.setup();
      const teamSend = await sendOwnFirstMessageAndHold({ user });
      seedPageDraft();
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await user.clear(await screen.findByRole("textbox"));
      const secondSend = holdNext({ path: "createConversation" });
      await typeAndSend({ user, text: TYPED });
      await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
      const secondChat = requestsCarrying(TYPED)[0]!.conversationId;
      await pressStopWhileFirstSendWaits({ user });

      seedPageDraft();
      await act(async () => secondSend.release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[secondChat]).toBe(true),
      );
      await act(async () => teamSend.release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );

      await waitFor(() => expect(stopsOf(`turn-${secondChat}`)).toHaveLength(1));
      expect(server.stops).toEqual([
        expect.objectContaining({ conversationId: secondChat, turnId: `turn-${secondChat}` }),
      ]);
      expect(stopsOf(`turn-${TEAM_CHAT}`)).toEqual([]);
    });
  });
});

describe("given two sends in one conversation, the first left before its ids arrived", () => {
  describe("when the first's late ids arrive, a page question takes the panel away, and the second fails", () => {
    /** @scenario "A later send's words in a conversation are not lost when an earlier send's ids land late" */
    it("holds the second send's words in that conversation for Send now, and sends them nowhere", async () => {
      // review 6507567435, continue-words-keyed-by-chat
      const user = userEvent.setup();
      await renderPanel();
      server.listed = [
        listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: false }),
        listChat({ id: THIRD_CHAT, title: THIRD_CHAT_TITLE, running: false }),
      ];
      await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await user.clear(await screen.findByRole("textbox"));
      const firstSend = holdNext({ path: "continueConversation" });
      await typeAndSend({ user, text: FIRST_IN_CHAT });
      await waitFor(() => expect(requestsCarrying(FIRST_IN_CHAT)).toHaveLength(1));

      // Away and back from Recent chats, which stops this tab's wait for the first send.
      await pickFromRecentChats({ user, title: THIRD_CHAT_TITLE });
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(THIRD_CHAT));
      await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await user.clear(await screen.findByRole("textbox"));
      const secondSend = holdNext({ path: "continueConversation" });
      await typeAndSend({ user, text: SECOND_IN_CHAT });
      await waitFor(() => expect(requestsCarrying(SECOND_IN_CHAT)).toHaveLength(1));

      await act(async () => firstSend.release());
      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      await act(async () => secondSend.fail());

      await waitFor(() => expect(queued()).toEqual([[OTHER_CHAT, SECOND_IN_CHAT]]));
      expect(queueHeldFor(OTHER_CHAT)).toBe(true);
      expect(requestsCarrying(SECOND_IN_CHAT)).toHaveLength(1);
    });
  });
});

describe("given a message is queued while Langy works in a conversation", () => {
  async function queueInRunningChat({ user }: { user: User }) {
    const rendered = await renderPanel();
    server.listed = [listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: true })];
    await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
    await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("active"));
    await user.clear(await screen.findByRole("textbox"));
    await typeAndSend({ user, text: QUEUED });
    await waitFor(() => expect(queued()).toEqual([[OTHER_CHAT, QUEUED]]));
    return rendered;
  }

  /** The queued message shows once where the person is, as not sent, with Copy. */
  async function expectQueuedShownOnceAsNotSent() {
    await waitFor(() => expect(unsent()).toEqual([QUEUED]));
    expect(screen.getAllByText(QUEUED)).toHaveLength(1);
    expect(screen.getByText(/This wasn't sent/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
    expect(queued()).toEqual([]);
    expect(requestsCarrying(QUEUED)).toEqual([]);
  }

  describe("when they delete that conversation from Recent chats", () => {
    /** @scenario "Words queued in a conversation that is deleted show once as not sent" */
    it("shows the message once as not sent in the new chat, and never sends it", async () => {
      const user = userEvent.setup();
      await queueInRunningChat({ user });

      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      const row = (await screen.findAllByRole("listitem")).find((item) =>
        item.textContent?.includes(OTHER_CHAT_TITLE),
      )!;
      await user.hover(row);
      await user.click(within(row).getByRole("button", { name: "Conversation actions" }));
      await user.click(await screen.findByRole("menuitem", { name: /delete/i }));
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBeNull());
      // A delete leaves Recent chats open; the same toggle goes back to the chat.
      await user.click(screen.getByRole("button", { name: "Recent chats" }));

      await expectQueuedShownOnceAsNotSent();
    });
  });

  describe("when the panel moves to another project of the same organisation", () => {
    /** @scenario "Words queued in one project show once as not sent after the panel moves to another project" */
    it("shows the message once as not sent in the other project, and sends it in neither", async () => {
      const user = userEvent.setup();
      const { rerender } = await queueInRunningChat({ user });

      hostProject.current = { id: "project-billing", slug: "billing", name: "billing" };
      rerender(<LangySidecar />);
      await waitFor(() =>
        expect(useLangyStore.getState().activeConversationScope?.projectId).toBe("project-billing"),
      );

      await expectQueuedShownOnceAsNotSent();
    });
  });
});
