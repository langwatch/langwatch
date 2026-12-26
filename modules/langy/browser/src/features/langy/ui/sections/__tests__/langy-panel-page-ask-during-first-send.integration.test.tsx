/**
 * A page draft or question arriving while a new team chat's first message is still sending.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (ADR-232, decision 10)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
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
/** useChat's stop: aborts the stream open in this tab. */
const chatStop = vi.hoisted(() => vi.fn());
/** The send in flight, as useChat holds its signal: a stop aborts this and nothing else. */
const sendAbort = vi.hoisted(() => ({ current: null as AbortController | null }));
/**
 * Chat.stop (ai index.mjs:13670-13677): aborts only while submitted or streaming, sets no
 * status.
 */
function chatStopLikeUseChat() {
  if (engine.read() !== "submitted" && engine.read() !== "streaming") return;
  sendAbort.current?.abort();
}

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

/** Re-renders the messages reads once a test changes what the fake server answers. */
const reads = vi.hoisted(() => {
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    read: () => version,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bump: () => {
      version += 1;
      listeners.forEach((listener) => listener());
    },
  };
});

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
  const { useSyncExternalStore } = await import("react");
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
        onTurnStream: {
          subscribe: (input: unknown) => {
            server.streams.push(input as { conversationId: string; turnId: string });
            return { unsubscribe: () => undefined };
          },
        },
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
            useSyncExternalStore(reads.subscribe, reads.read);
            // keepPreviousData: while this read is on its way, the last chat's answer stands in.
            const shownFrom = server.placeholderFrom[conversationId];
            const readId = shownFrom ?? conversationId;
            const text = server.history[readId];
            const data = text
              ? {
                  messages: [
                    {
                      id: `history-${readId}`,
                      role: "user" as const,
                      parts: [{ type: "text", text }],
                      createdAtMs: 0,
                    },
                  ],
                  lastError: server.lastError[readId] ?? null,
                  isTurnInFlight: readId in server.inFlight,
                  inFlightTurnId: server.inFlight[readId] ?? null,
                  shouldAskFeedback: false,
                  eventCursor: null,
                  currentTurnId: null,
                }
              : undefined;
            return {
              data,
              isLoading: false,
              isFetching: !!shownFrom,
              isError: false,
              isSuccess: !!data,
              isFetched: !!data && !shownFrom,
              isPlaceholderData: !!data && !!shownFrom,
            };
          },
        },
        stopTurn: {
          useMutation: () => ({
            mutateAsync: (input: unknown) => {
              const stop = input as StopInput;
              server.stops.push(stop);
              return server.stopAnswer[stop.turnId]?.() ?? Promise.resolve({ ok: true });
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
import {
  type LangyDraftImage,
  useLangyComposerImages,
} from "../../../../composer/behavior/langy-composer-images.store.ts";
import {
  firstSendKey,
  isQueueHeld,
  useLangyMessageQueue,
} from "../../../../composer/behavior/langy-message-queue.store.ts";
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
const TYPED = "half a thought of my own";
const QUEUED = "and the agents in the support project too";
const PRIVATE_FIRST = "a private question of my own";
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

/** The fake server: every create mints its own id and remembers what it was created as. */
const server = {
  seq: 0,
  createdAs: new Map<string, string>(),
  holdNextCreate: null as Promise<void> | null,
  holdNextContinue: null as Promise<void> | null,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  stops: [] as StopInput[],
  /** How the server answers a turn's stop, when not with a plain ok. */
  stopAnswer: {} as Record<string, () => Promise<unknown>>,
  /** What a conversation's stored history reads back as, once a test has it persisted. */
  history: {} as Record<string, string>,
  /** The turn the durable record has in flight for a conversation; null before it names one. */
  inFlight: {} as Record<string, string | null>,
  /** How a conversation's last answer failed, as its durable record reads it back. */
  lastError: {} as Record<string, string>,
  /** A chat whose read is still on its way, and the chat whose answer stands in meanwhile. */
  placeholderFrom: {} as Record<string, string>,
  /** The person's chats in Recent chats. */
  listed: [] as LangyConversationListItemDto[],
  /** The creates whose request failed, in the order they failed. */
  failedCreates: [] as string[],
  /** Every turn stream this tab opened. */
  streams: [] as { conversationId: string; turnId: string }[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  if (isCreate) server.createdAs.set(id, input.visibility ?? "(none)");
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : server.holdNextContinue;
  if (isCreate) server.holdNextCreate = null;
  else server.holdNextContinue = null;
  if (hold) {
    await hold.catch((error: unknown) => {
      if (isCreate) server.failedCreates.push(id);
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

/** Holds the next continue until the returned release runs, as a slow server does. */
function holdNextContinue(): () => void {
  let release!: () => void;
  server.holdNextContinue = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

/** Holds the next continue until the returned fail runs, as a send that never gets its ids. */
function failNextContinue(): () => void {
  let fail!: (error: Error) => void;
  server.holdNextContinue = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  return () => fail(new Error("continue failed"));
}

/** What waits in the queue, as [the conversation it waits for, its text]. */
const queued = () => {
  const { messages } = useLangyMessageQueue.getState();
  return messages.map(({ conversationId, text }) => [conversationId, text]);
};

/** The words set aside with chats the panel left, which no chat on screen shows or sends. */
const setAside = () => useLangyMessageQueue.getState().behindLeftFirstSend.map(({ text }) => text);

/** The words of a chat left behind, shown once as not sent wherever the person is. */
const unsent = () => useLangyMessageQueue.getState().unsent.map(({ text }) => text);

const queueHeldFor = (conversationId: string | null) =>
  isQueueHeld({ held: useLangyMessageQueue.getState().held, conversationId });

const requestsCarrying = (text: string) =>
  server.log.filter(({ input }) => JSON.stringify(input.messages ?? []).includes(text));

let messageSeq = 0;
/**
 * The engine forwards a send to the panel's real transport, with useChat's status around it. A
 * failed send ends in useChat's error, never a throw, as useChat does.
 */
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
      // A stop aborts the stream it reads, which useChat ends as ready.
      controller.signal.addEventListener("abort", () => engine.set("ready"), { once: true });
    } catch (error) {
      // useChat ends a send its stop aborted quietly: no error, no failure shown.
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

/** The team chat's own requests carry none of the page's words or context. */
function expectTeamChatGetsNothingFromPage() {
  const teamRequests = ledger().filter((row) => row.conversationId === TEAM_CHAT);
  expect(teamRequests.length).toBeGreaterThan(0);
  expect(teamRequests.filter((row) => row.carriesPage)).toEqual([]);
}

/** Opened before Recent chats lists it, so only what this tab sent it as can mark it. */
async function expectTeamChatWearsTeamMarker() {
  expect(server.createdAs.get(TEAM_CHAT)).toBe("team");
  act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
  expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
}

const teamMarker = () => screen.queryByRole("button", { name: /^Team/ });

/** Another of the person's chats, whose turn the durable record has running elsewhere. */
const OTHER_CHAT = "conv-other";
const OTHER_CHAT_TITLE = "Refund triage";

/** Listed, so the panel reads it straight away: an unlisted chat waits on its detail read. */
function listRunningOtherChat({
  visibility = "private",
}: { visibility?: "private" | "team" } = {}) {
  server.listed = [
    {
      id: OTHER_CHAT,
      title: OTHER_CHAT_TITLE,
      isShared: false,
      isOwn: true,
      origin: "interactive",
      visibility,
      access: "open",
      messageCount: 2,
      lastActivityAtMs: Date.now(),
    },
  ];
  server.history[OTHER_CHAT] = "an earlier question";
  server.inFlight[OTHER_CHAT] = "turn-other";
}

const stopsOf = (turnId: string) => server.stops.filter((stop) => stop.turnId === turnId);

/** Opens the other chat from Recent chats, its answer running. */
async function openRunningOtherChat({
  user,
  visibility,
}: {
  user: ReturnType<typeof userEvent.setup>;
  visibility?: "private" | "team";
}) {
  listRunningOtherChat({ visibility });
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }));
  await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("active"));
}

const OTHER_QUESTION = "and how many refunds were triaged?";

/** The other chat, listed with its answer long finished. */
function listIdleOtherChat() {
  listRunningOtherChat();
  delete server.inFlight[OTHER_CHAT];
}

/**
 * Opens the other chat, its answer long finished, with an empty composer. Opening stops this
 * tab's stream, which useChat ends as ready, so a send there truly goes out.
 */
async function openIdleOtherChat({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  listIdleOtherChat();
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }));
  await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
  await waitFor(() => expect(engine.read()).toBe("ready"));
  await user.clear(await screen.findByRole("textbox"));
}

/** Opens the other chat, its answer long finished, and sends there; returns that chat's turn. */
async function sendInIdleOtherChat({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  await openIdleOtherChat({ user });
  await typeAndSend({ user, text: OTHER_QUESTION });
  await waitFor(() =>
    expect(requestsCarrying(OTHER_QUESTION)).toEqual([
      expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
    ]),
  );
  await waitFor(() => expect(useLangyStore.getState().activeTurnId).not.toBeNull());
  expect(await screen.findByRole("button", { name: "Stop" })).toBeInTheDocument();
  return turnState();
}

/** Nothing is left that could send a Stop: no press waiting for a turn id, no kept Stop. */
function expectNoStopLeftToSend() {
  const { stopPending, leftTurnToStop } = useLangyStore.getState();
  expect({ stopPending, leftTurnToStop }).toEqual({ stopPending: false, leftTurnToStop: null });
}

/** One stop, for the team turn, and no second one once nothing is left that could send one. */
async function expectOnlyTheTeamTurnStopped({ teamChat = TEAM_CHAT }: { teamChat?: string } = {}) {
  await waitFor(() => expect(server.stops).toHaveLength(1));
  await waitFor(expectNoStopLeftToSend);
  expect(server.stops).toEqual([
    expect.objectContaining({ conversationId: teamChat, turnId: `turn-${teamChat}` }),
  ]);
}

const turnState = () => {
  const { turnPhase, activeTurnId, backendSawTurnInFlight, stopPending } = useLangyStore.getState();
  return { turnPhase, activeTurnId, backendSawTurnInFlight, stopPending };
};

/**
 * The team turn's Stop, pressed on the page's chat, fails once the ids land; then the team chat is
 * opened and read, its record holding `inFlightTurnId` in flight (null: nothing runs there).
 */
async function failLeftStopThenOpenTeamChat({
  user,
  inFlightTurnId,
  isTurnInFlight = inFlightTurnId !== null,
}: {
  user: ReturnType<typeof userEvent.setup>;
  inFlightTurnId: string | null;
  /** With `inFlightTurnId` null: the record has the turn running but has not named it yet. */
  isTurnInFlight?: boolean;
}) {
  server.stopAnswer["turn-conv-1"] = () => Promise.reject(new Error("stop failed"));
  const release = await sendOwnFirstMessageAndHold({ user });
  await stopOnPageChat({ user });
  await act(async () => release());
  await waitFor(() => expect(useLangyStore.getState().leftTurnToStop?.failed).toBe(true));

  server.history[TEAM_CHAT] = OWN;
  if (isTurnInFlight) server.inFlight[TEAM_CHAT] = inFlightTurnId;
  act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
  // A successful read of its record confirms it, in the commit that hands the record to Stop.
  await waitFor(() =>
    expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBeUndefined(),
  );
}

/** A page draft takes over the waiting first send's chat, and Stop is pressed there. */
async function stopOnPageChat({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  seedPageDraft(createLangyAsk());
  await user.click(await screen.findByRole("button", { name: "Stop" }));
}

/**
 * A page draft leaves the first send; they send in the idle other chat; a page then asks, and the
 * other chat's ids land. Returns what answers the first send (its release, unless named).
 */
async function sendInOtherChatThenPageAsks({
  user,
  holdFirstCreate = holdNextCreate,
}: {
  user: ReturnType<typeof userEvent.setup>;
  holdFirstCreate?: () => () => void;
}) {
  const release = await sendOwnFirstMessageAndHold({ user, holdFirstCreate });
  seedPageDraft(createLangyAsk());
  await openIdleOtherChat({ user });
  const releaseOtherSend = holdNextContinue();
  await typeAndSend({ user, text: OTHER_QUESTION });
  await waitFor(() => expect(requestsCarrying(OTHER_QUESTION)).toHaveLength(1));
  act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
  await act(async () => releaseOtherSend());
  await waitFor(() => expect(engine.read()).toBe("streaming"));
  return release;
}

/** Not adopted here, the other chat's stream ends at once, so the page's question goes out. */
async function pageQuestionGoesOut() {
  await finishTurn();
  await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
  const [pageAsk] = requestsCarrying(PAGE_QUESTION);
  await waitFor(() =>
    expect(useLangyStore.getState().activeConversationId).toBe(pageAsk!.conversationId),
  );
  return pageAsk!;
}

/**
 * The page's question goes out in its own chat and Stop is pressed while it waits for its ids,
 * the first send's ids still held too. Returns both releases and the question's turn.
 */
async function stopWhilePageQuestionSends({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  const releaseFirstSend = await sendInOtherChatThenPageAsks({ user });
  const releaseQuestion = holdNextCreate();
  await finishTurn();
  await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
  const questionTurnId = `turn-${requestsCarrying(PAGE_QUESTION)[0]!.conversationId}`;
  await user.click(await screen.findByRole("button", { name: "Stop" }));
  expect(server.stops).toEqual([]);
  return { releaseFirstSend, releaseQuestion, questionTurnId };
}

/** One stop, for the page question's turn; the team turn runs on, noted as theirs. */
async function expectOnlyTheQuestionStopped(questionTurnId: string) {
  await waitFor(() => expect(server.stops).toHaveLength(1));
  await waitFor(expectNoStopLeftToSend);
  expect(server.stops).toEqual([expect.objectContaining({ turnId: questionTurnId })]);
  expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true);
}

/**
 * The team chat's first send waits; they start a new private chat and send its first message,
 * which waits too, words queued behind it if asked; a page then asks. Returns what answers each
 * send, and the private chat.
 */
async function sendInNewPrivateChatThenPageAsks({
  user,
  holdTeamCreate = holdNextCreate,
  holdPrivateCreate = holdNextCreate,
  queueBehindPrivate = false,
}: {
  user: ReturnType<typeof userEvent.setup>;
  holdTeamCreate?: () => () => void;
  holdPrivateCreate?: () => () => void;
  queueBehindPrivate?: boolean;
}) {
  const answerTeamSend = await sendOwnFirstMessageAndHold({
    user,
    holdFirstCreate: holdTeamCreate,
  });
  // New chat stops this tab's stream, which useChat ends as ready.
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
  await waitFor(() => expect(engine.read()).toBe("ready"));
  const releasePrivateSend = holdPrivateCreate();
  await typeAndSend({ user, text: PRIVATE_FIRST });
  await waitFor(() => expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1));
  const privateChat = requestsCarrying(PRIVATE_FIRST)[0]!.conversationId;
  if (queueBehindPrivate) await queueBehindFirstSend({ user });
  act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
  return { answerTeamSend, releasePrivateSend, privateChat };
}

/** The private chat's ids land: noted as theirs and private, and the page's question goes out. */
async function expectPrivateChatNotedThenPageAsks({
  releasePrivateSend,
  privateChat,
}: {
  releasePrivateSend: () => void;
  privateChat: string;
}) {
  await act(async () => releasePrivateSend());
  await waitFor(() =>
    expect(useLangyStore.getState().unconfirmedConversations[privateChat]).toBe(true),
  );
  expect(useLangyStore.getState().activeConversationId).toBeNull();
  expect(useLangyStore.getState().startedVisibility[privateChat]).toBe("private");
  expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).not.toBe("private");
  expect(useLangyStore.getState().awaitingFirstSend).toBeNull();
  const pageAsk = await pageQuestionGoesOut();
  expect(pageAsk).toMatchObject({ path: "createConversation", input: { visibility: "private" } });
  expect([TEAM_CHAT, privateChat]).not.toContain(pageAsk.conversationId);
  expect(useLangyStore.getState().activeConversationId).toBe(pageAsk.conversationId);
}

/** Every chat the panel opens from now on, in order, until `stop` runs. */
function recordOpenedChats() {
  const opened: (string | null)[] = [];
  const stop = useLangyStore.subscribe((state, previous) => {
    if (state.activeConversationId !== previous.activeConversationId) {
      opened.push(state.activeConversationId);
    }
  });
  return { opened, stop };
}

/**
 * The team send's late ids land after the private send settled: the team chat is noted, never
 * opened, and the page's waiting question then goes out in its own private chat, not the team's.
 */
async function expectTeamChatNotedThenPageAsks({
  answerTeamSend,
  privateChat,
}: {
  answerTeamSend: () => void;
  privateChat: string;
}) {
  const { opened, stop } = recordOpenedChats();
  await act(async () => answerTeamSend());
  await waitFor(() =>
    expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
  );
  expect(useLangyStore.getState().activeConversationId).toBeNull();
  expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
  expect(useLangyStore.getState().awaitingFirstSend).toBeNull();

  const pageAsk = await pageQuestionGoesOut();
  stop();
  expect(opened).toEqual([pageAsk.conversationId]);
  expect(pageAsk).toMatchObject({ path: "createConversation", input: { visibility: "private" } });
  expect([TEAM_CHAT, privateChat]).not.toContain(pageAsk.conversationId);
  expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1);
  expectTeamChatGetsNothingFromPage();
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
async function sendOwnFirstMessageAndHold({
  user,
  holdFirstCreate = holdNextCreate,
}: {
  user: ReturnType<typeof userEvent.setup>;
  holdFirstCreate?: () => () => void;
}) {
  await openNewTeamChat();
  const release = holdFirstCreate();
  await typeAndSend({ user, text: OWN });
  await waitFor(() => expect(server.log).toHaveLength(1));
  expect((await screen.findAllByText(OWN)).length).toBeGreaterThan(0);
  return release;
}

/** The held request answers with its ids; the engine settles once that send is done. */
async function landHeldIds(release: () => void) {
  await act(async () => release());
  await waitFor(() => expect(engine.read()).toBe("streaming"));
  await finishTurn();
}

/** Their own message, sent while the first one waits, goes into the new chat's queue. */
async function queueBehindFirstSend({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  await typeAndSend({ user, text: QUEUED });
  await waitFor(() => expect(queued()).toEqual([[null, QUEUED]]));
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
  server.holdNextCreate = null;
  server.holdNextContinue = null;
  server.log = [];
  server.stops = [];
  server.stopAnswer = {};
  server.history = {};
  server.inFlight = {};
  server.lastError = {};
  server.placeholderFrom = {};
  server.listed = [];
  server.failedCreates = [];
  server.streams = [];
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
    awaitingFirstSend: null,
    // A page question one test leaves unsent is otherwise asked when the next test's panel opens.
    pendingPrompt: null,
    pendingPromptContinues: false,
    askOrigin: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("given a team member's first message in a new team chat is still sending", () => {
  describe("when a page writes a draft for them and they send it once the id arrives", () => {
    /** @scenario "A page draft arriving while the first message sends starts its own private chat" */
    it("puts the draft in a new private chat; the team chat keeps its Team marker", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      seedPageDraft(createLangyAsk());
      await landHeldIds(release);
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      expectTeamChatGetsNothingFromPage();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when a page asks a question", () => {
    /** @scenario "A page question asked while the first message sends starts its own private chat" */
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
    /** @scenario "A follow-up from that page goes on in the page's own private chat" */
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
      expect(teamMarker()).toBeNull();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when a page writes a draft for them and the team chat's id arrives", () => {
    /** @scenario "A team conversation left by a page's new chat keeps its Team marker" */
    it("shows the page's new chat with no Team marker and the team chat with one", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      seedPageDraft(createLangyAsk());
      // From the moment the page starts its chat, the team message is not shown in it.
      expect(screen.queryAllByText(OWN)).toEqual([]);
      expect(teamMarker()).toBeNull();
      await landHeldIds(release);

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
      expect(teamMarker()).toBeNull();
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when the first message is sent again by a retry and a page writes a draft", () => {
    /** @scenario "A retried first message leaves a page draft to its own private chat" */
    it("sends the draft into a new private chat, not the team chat being retried", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const release = holdNextCreate();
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
      await finishTurn();
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expectPageContentOnlyInPrivate();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when they press Stop before the id arrives and a page then writes a draft", () => {
    /** @scenario "A Stop pressed during the first send still stops it when a page writes a draft" */
    it("stops the team chat's turn once its id arrives; the page's chat stays open", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      await user.click(await screen.findByRole("button", { name: "Stop" }));
      seedPageDraft(createLangyAsk());
      await landHeldIds(release);

      await expectOnlyTheTeamTurnStopped();
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
    });
  });

  describe("when they press Stop before the id arrives and a page then asks a question", () => {
    /** @scenario "A Stop pressed during the first send still stops it when a page asks a question" */
    it("stops the team chat's turn once its id arrives, and only that turn", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      await user.click(await screen.findByRole("button", { name: "Stop" }));
      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      await landHeldIds(release);
      await waitFor(() => expect(server.log).toHaveLength(2));

      await expectOnlyTheTeamTurnStopped();
    });
  });

  describe("when a page writes a draft and they then press Stop before the id arrives", () => {
    /** @scenario "Stop stays available for the waiting first send after a page writes a draft" */
    it("shows Stop on the page's chat; it stops the team turn once the id arrives", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });

      await stopOnPageChat({ user });
      // The send has no turn id to name yet, so the stop waits for it.
      expect(server.stops).toEqual([]);
      await landHeldIds(release);

      await expectOnlyTheTeamTurnStopped();
      // Nothing runs on the page's chat now: its Stop goes.
      await waitFor(() => expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull());
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
    });
  });

  describe("when they press Stop on the page's chat and the page then asks a question", () => {
    /** @scenario "A Stop pressed on the page's chat survives a page question" */
    it("still stops the team chat's turn once its id arrives, and only that turn", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });

      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      await landHeldIds(release);
      await waitFor(() => expect(server.log).toHaveLength(2));

      await expectOnlyTheTeamTurnStopped();
    });
  });

  describe("when they press Stop on the page's chat and then open another chat", () => {
    /** @scenario "A Stop pressed on the page's chat survives opening another chat" */
    it("stops the team chat's turn once its id arrives; the open chat's turn runs on", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });

      listRunningOtherChat();
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      );
      await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("active"));
      expect(await screen.findByRole("button", { name: "Stop" })).toBeInTheDocument();
      const openChatTurn = turnState();
      // Opening a chat resets the engine; only what the ids landing does counts from here.
      chatStop.mockClear();
      await act(async () => release());

      await expectOnlyTheTeamTurnStopped();
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expect(turnState()).toEqual(openChatTurn);
      expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
      // The team send never streamed into this tab, so the open chat's stream is not cut off.
      expect(chatStop).not.toHaveBeenCalled();
    });
  });

  describe("when they press Stop on the page's chat, then open another chat and send there", () => {
    // The longest walk in the file: no typing delay, and room for a loaded full-suite run.
    it(
      "stays on that chat and stops the team chat's turn once its id arrives",
      { timeout: 15_000 },
      async () => {
        const user = userEvent.setup({ delay: null });
        const release = await sendOwnFirstMessageAndHold({ user });
        await stopOnPageChat({ user });

        await sendInIdleOtherChat({ user });
        await act(async () => release());

        await waitFor(() => {
          const { unconfirmedConversations, activeConversationId, stopPending, leftTurnToStop } =
            useLangyStore.getState();
          expect({
            teamChatNoted: unconfirmedConversations[TEAM_CHAT],
            activeConversationId,
            teamStops: stopsOf("turn-conv-1").length,
            stopPending,
            leftTurnToStop,
          }).toEqual({
            teamChatNoted: true,
            activeConversationId: OTHER_CHAT,
            teamStops: 1,
            stopPending: false,
            leftTurnToStop: null,
          });
        });
      },
    );
  });

  describe("when a page writes a draft, then they open another chat and send there", () => {
    /** @scenario "A first send a page left stays left when they send in another chat" */
    it("stays on that chat with its turn running; the team chat is only noted", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());

      const openChatTurn = await sendInIdleOtherChat({ user });
      await act(async () => release());

      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expect(turnState()).toEqual(openChatTurn);
      expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
    });
  });

  describe("when a page writes a draft and they then open another chat", () => {
    /** @scenario "Opening another chat keeps the composer's words, which go only when they send" */
    it("sends none of the page's words until they press Send, then once, into that chat", async () => {
      const user = userEvent.setup();
      await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      const pageRequests = () => ledger().filter(({ carriesPage }) => carriesPage);

      listIdleOtherChat();
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      );
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      expect(pageRequests()).toEqual([]);
      expect(await screen.findByText("an earlier question")).toBeInTheDocument();
      await waitFor(() => expect(engine.read()).toBe("ready"));
      expect(pageRequests()).toEqual([]);
      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);

      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(pageRequests()).toHaveLength(1));
      expect(pageRequests()).toEqual([
        expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
      ]);
    });
  });

  describe("when a page writes a draft, they send in another chat, the id lands, then that send fails", () => {
    /** @scenario "Words sent in another chat come back when that send fails after the first send's id arrived" */
    it("gives that chat's words back in its composer", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      await openIdleOtherChat({ user });
      const failOtherSend = failNextContinue();
      await typeAndSend({ user, text: OTHER_QUESTION });
      await waitFor(() =>
        expect(requestsCarrying(OTHER_QUESTION)).toEqual([
          expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
        ]),
      );
      expect(useLangyStore.getState().draft).toBe("");

      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      await act(async () => failOtherSend());

      await waitFor(() => expect(useLangyStore.getState().draft).toBe(OTHER_QUESTION));
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
    });
  });

  describe("when they send in another chat and a link takes them away and back before it fails", () => {
    const THIRD_CHAT = "conv-third";
    const THIRD_CHAT_TITLE = "Latency review";
    const IMAGE_QUESTION = "What does [▣ refunds.png] show?";
    const IMAGE: LangyDraftImage = {
      key: "refunds",
      label: "[▣ refunds.png]",
      fileName: "refunds.png",
      mediaType: "image/png",
      status: "ready",
      attachment: {
        objectId: "storedobject_refunds",
        url: "/api/files/project-support/storedobject_refunds/refunds.png",
        filename: "refunds.png",
        mediaType: "image/png",
        byteLength: 4,
      },
    };

    /**
     * A link opens the chat. Unlike a pick from Recent chats, which stops the send on screen, this
     * move leaves the send going while a first send a page left waits.
     */
    async function openFromLink(conversationId: string) {
      act(() => useLangyStore.getState().selectConversation(conversationId));
      await waitFor(() =>
        expect(useLangyStore.getState().activeConversationId).toBe(conversationId),
      );
    }

    /** The other chat's send, with an image, waits for its ids while they leave it and return. */
    async function sendWithImageThenLeaveAndReturn({
      user,
    }: {
      user: ReturnType<typeof userEvent.setup>;
    }) {
      await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      await openIdleOtherChat({ user });
      server.listed = [
        ...server.listed,
        { ...server.listed[0]!, id: THIRD_CHAT, title: THIRD_CHAT_TITLE },
      ];
      server.history[THIRD_CHAT] = "a question from last week";
      const failOtherSend = failNextContinue();
      act(() => {
        useLangyStore.getState().setDraft(IMAGE_QUESTION);
        useLangyComposerImages.setState({ images: [IMAGE] });
      });
      await typeAndSend({ user, text: "" });
      await waitFor(() =>
        expect(requestsCarrying(IMAGE_QUESTION)).toEqual([
          expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
        ]),
      );
      expect(useLangyComposerImages.getState().images).toEqual([]);

      await openFromLink(THIRD_CHAT);
      await openFromLink(OTHER_CHAT);
      expect(engine.read()).toBe("submitted");
      expect(useLangyStore.getState().draft).toBe("");
      return failOtherSend;
    }

    /** @scenario "Words sent in a conversation come back there when its send fails after they left it and returned" */
    it("gives the words and the image back in that chat's composer", async () => {
      const user = userEvent.setup();
      const failOtherSend = await sendWithImageThenLeaveAndReturn({ user });

      await act(async () => failOtherSend());

      await waitFor(() => expect(useLangyStore.getState().draft).toBe(IMAGE_QUESTION));
      expect(useLangyComposerImages.getState().images).toEqual([IMAGE]);
      expect(queued()).toEqual([]);
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
    });

    /** @scenario "Words sent in a conversation come back there when its send fails after they left it and returned" */
    it("holds the words and the image there for Send now when they have typed a draft, which stays", async () => {
      const user = userEvent.setup();
      const failOtherSend = await sendWithImageThenLeaveAndReturn({ user });
      await user.type(await screen.findByRole("textbox"), TYPED);
      expect(useLangyStore.getState().draft).toBe(TYPED);

      await act(async () => failOtherSend());

      await waitFor(() => expect(queued()).toEqual([[OTHER_CHAT, IMAGE_QUESTION]]));
      expect(useLangyMessageQueue.getState().messages[0]?.images).toEqual([IMAGE]);
      expect(queueHeldFor(OTHER_CHAT)).toBe(true);
      expect(await screen.findByRole("button", { name: "Send now" })).toBeInTheDocument();
      expect(useLangyStore.getState().draft).toBe(TYPED);
      expect(useLangyComposerImages.getState().images).toEqual([]);
    });
  });

  describe("when a page writes a draft, they send in another chat, and a page asks before either id lands", () => {
    /** @scenario "A message sent in another chat is not taken for the first send when a page then asks" */
    it("keeps the first send waiting for its own id, then notes the team chat when it lands", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      await openIdleOtherChat({ user });
      const releaseOtherSend = holdNextContinue();
      await typeAndSend({ user, text: OTHER_QUESTION });
      await waitFor(() => expect(requestsCarrying(OTHER_QUESTION)).toHaveLength(1));

      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      await act(async () => releaseOtherSend());
      // The other chat's request has answered with its ids, whatever the panel made of them.
      await waitFor(() => expect(engine.read()).toBe("streaming"));

      const afterOtherIds = useLangyStore.getState();
      expect(afterOtherIds.awaitingFirstSend?.leftForPage).toBe(true);
      expect(afterOtherIds.activeConversationId).toBeNull();
      expect(afterOtherIds.unconfirmedConversations[OTHER_CHAT]).toBeUndefined();
      expect(afterOtherIds.startedVisibility[OTHER_CHAT]).toBeUndefined();

      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      expect(useLangyStore.getState().awaitingFirstSend).toBeNull();
    });
  });

  describe("when they send in another chat and a page's question then moves them away from it", () => {
    /** @scenario "A conversation they moved away from is not opened when its reply starts" */
    it("stays on the page's private chat, which asks its question; that chat's reply goes on there", async () => {
      const user = userEvent.setup();
      await sendInOtherChatThenPageAsks({ user });

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().unconfirmedConversations[OTHER_CHAT]).toBeUndefined();
      expect(useLangyStore.getState().activeTurnId).toBeNull();

      const pageAsk = await pageQuestionGoesOut();
      expect(pageAsk).toMatchObject({
        path: "createConversation",
        input: { visibility: "private" },
      });
      expect(requestsCarrying(OTHER_QUESTION)).toEqual([
        expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
      ]);
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      expect(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      ).toBeInTheDocument();
    });
  });

  describe("when the page's question has gone out in its own chat and the first message's id then arrives", () => {
    /** @scenario "A first send left behind is not opened when a page's question went out first" */
    it("notes the team chat without opening it; the page's chat keeps its question's turn", async () => {
      const user = userEvent.setup();
      const release = await sendInOtherChatThenPageAsks({ user });
      const pageAsk = await pageQuestionGoesOut();
      await waitFor(() =>
        expect(useLangyStore.getState().activeTurnId).toBe(`turn-${pageAsk.conversationId}`),
      );

      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );

      expect(useLangyStore.getState().activeConversationId).toBe(pageAsk.conversationId);
      expect(useLangyStore.getState().activeTurnId).toBe(`turn-${pageAsk.conversationId}`);
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      expectTeamChatGetsNothingFromPage();
      // The other chat's send was theirs, with the page's draft they kept in the composer.
      expect(requestsCarrying(PAGE_QUESTION)).toEqual([
        expect.objectContaining({
          path: "createConversation",
          input: expect.objectContaining({ visibility: "private" }),
        }),
      ]);
    });
  });

  describe("when they press Stop while the page's question sends, and its id lands first", () => {
    /** @scenario "A Stop pressed while the page's question sends stops that question, its id first" */
    it("stops only the question's turn; the team chat's turn runs on", async () => {
      const user = userEvent.setup();
      const { releaseFirstSend, releaseQuestion, questionTurnId } =
        await stopWhilePageQuestionSends({ user });

      await act(async () => releaseQuestion());
      await waitFor(() => expect(stopsOf(questionTurnId)).toHaveLength(1));
      await act(async () => releaseFirstSend());

      await expectOnlyTheQuestionStopped(questionTurnId);
    });
  });

  describe("when they press Stop while the page's question sends, and the first message's id lands first", () => {
    /** @scenario "A Stop pressed while the page's question sends stops that question, the first message's id first" */
    it("stops only the question's turn once its id lands; the team chat's turn runs on", async () => {
      const user = userEvent.setup();
      const { releaseFirstSend, releaseQuestion, questionTurnId } =
        await stopWhilePageQuestionSends({ user });

      await act(async () => releaseFirstSend());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      await act(async () => releaseQuestion());

      await expectOnlyTheQuestionStopped(questionTurnId);
    });
  });

  describe("when the first message fails while the page's question sends", () => {
    /** @scenario "A first message failing while the page's question sends leaves that question sending" */
    it("keeps the question sending with its Stop; its answer runs once its id lands", async () => {
      const user = userEvent.setup();
      const failFirstSend = await sendInOtherChatThenPageAsks({
        user,
        holdFirstCreate: failNextCreate,
      });
      const releaseQuestion = holdNextCreate();
      await finishTurn();
      await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
      const questionChat = requestsCarrying(PAGE_QUESTION)[0]!.conversationId;
      const questionOnScreen = () => JSON.stringify(engine.readMessages()).includes(PAGE_QUESTION);
      expect(await screen.findByRole("button", { name: "Stop" })).toBeInTheDocument();

      await act(async () => failFirstSend());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());

      // The failed send never ran on the page's chat, so the question's phase is its own.
      expect(useLangyStore.getState().turnPhase).toBe("active");
      expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
      expect(questionOnScreen()).toBe(true);

      await act(async () => releaseQuestion());
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(questionChat));
      expect(useLangyStore.getState().activeTurnId).toBe(`turn-${questionChat}`);
      expect(useLangyStore.getState().turnPhase).toBe("active");
      expect(questionOnScreen()).toBe(true);
    });
  });

  describe("when they start a new private chat and send there before the first id, then a page asks", () => {
    /** @scenario "A second new chat's first message is not taken for the first one when a page asks" */
    it("notes the private chat without opening it and asks in the page's own chat", async () => {
      const user = userEvent.setup();
      const { answerTeamSend, releasePrivateSend, privateChat } =
        await sendInNewPrivateChatThenPageAsks({ user });

      await act(async () => answerTeamSend());

      await expectPrivateChatNotedThenPageAsks({ releasePrivateSend, privateChat });
    });
  });

  describe("when they start a new private chat and send there before the first id, a page asks, and the first send fails", () => {
    /** @scenario "A second new chat's first message is not handed back when the first one fails after a page asks" */
    it("shows no failure, hands back none of the private chat's words, and notes that chat", async () => {
      const user = userEvent.setup();
      const { answerTeamSend, releasePrivateSend, privateChat } =
        await sendInNewPrivateChatThenPageAsks({ user, holdTeamCreate: failNextCreate });

      await act(async () => answerTeamSend());
      // New chat ended this tab's wait for it, so its late failure reaches the panel alone.
      await waitFor(() => expect(server.failedCreates).toEqual([TEAM_CHAT]));

      expect(engine.readError()).toBeUndefined();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(queued()).not.toContainEqual([null, PRIVATE_FIRST]);
      expect(useLangyStore.getState().awaitingFirstSend).toMatchObject({
        text: PRIVATE_FIRST,
        visibility: "private",
        leftForPage: true,
      });
      await expectPrivateChatNotedThenPageAsks({ releasePrivateSend, privateChat });
    });
  });

  describe("when they start a new private chat and send there before the first id, a page asks, and the private id lands first", () => {
    /** @scenario "A second new chat's first message landing first leaves the first one's late ids unopened" */
    it("notes both chats without opening either, and asks the page's question only in its own chat", async () => {
      // review thread IcL02
      const user = userEvent.setup();
      const { answerTeamSend, releasePrivateSend, privateChat } =
        await sendInNewPrivateChatThenPageAsks({ user });

      await act(async () => releasePrivateSend());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[privateChat]).toBe(true),
      );
      expect(useLangyStore.getState().startedVisibility[privateChat]).toBe("private");
      expect(useLangyStore.getState().activeConversationId).toBeNull();

      await expectTeamChatNotedThenPageAsks({ answerTeamSend, privateChat });
    });
  });

  describe("when they start a new private chat, queue words and a page asks, the private send fails, then the first id lands", () => {
    /** @scenario "A second new chat's failed first message never joins the first one's queue" */
    it("shows the private chat's words once as not sent, never in the team chat's queue", async () => {
      // review thread IcL02
      const user = userEvent.setup();
      const {
        answerTeamSend,
        releasePrivateSend: failPrivateSend,
        privateChat,
      } = await sendInNewPrivateChatThenPageAsks({
        user,
        holdPrivateCreate: failNextCreate,
        queueBehindPrivate: true,
      });
      expect(setAside()).toEqual([QUEUED]);

      await act(async () => failPrivateSend());
      await waitFor(() => expect(server.failedCreates).toEqual([privateChat]));
      await waitFor(() => expect(unsent()).toEqual([PRIVATE_FIRST, QUEUED]));
      expect(await screen.findByText(/These weren't sent/)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();

      await expectTeamChatNotedThenPageAsks({ answerTeamSend, privateChat });
      expect(queued()).toEqual([]);
      expect(setAside()).toEqual([]);
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1);
      expect(requestsCarrying(QUEUED)).toEqual([]);
    });
  });

  describe("when they press Stop on the page's chat and then start a new chat", () => {
    /** @scenario "A Stop pressed on the page's chat survives starting a new chat" */
    it("stops the team chat's turn once its id arrives; the new chat stays open", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      // New chat ended this tab's wait for the send, so its ids land without a stream here.
      await act(async () => release());

      await expectOnlyTheTeamTurnStopped();
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe("");
    });
  });

  describe("when the left Stop fails while another chat is Stopping", () => {
    /** @scenario "A failed Stop for the left first send leaves the open chat's Stop alone" */
    it("that chat stays Stopping and the team Stop can be retried", async () => {
      const user = userEvent.setup();
      server.stopAnswer["turn-conv-1"] = () => Promise.reject(new Error("stop failed"));
      let failOpenChatStop: () => void = () => undefined;
      server.stopAnswer["turn-other"] = () =>
        new Promise((_resolve, reject) => {
          failOpenChatStop = () => reject(new Error("stop failed"));
        });
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));
      await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("stopping"));

      await act(async () => release());
      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(1));
      // The failure is handed back: the team Stop is kept for the next press.
      await waitFor(() => expect(useLangyStore.getState().leftTurnToStop?.failed).toBe(true));
      expect(useLangyStore.getState().turnPhase).toBe("stopping");

      // The open chat's own Stop fails too, so Stop is offered again: that press retries both.
      delete server.stopAnswer["turn-conv-1"];
      await act(async () => failOpenChatStop());
      await user.click(await screen.findByRole("button", { name: "Stop" }));
      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(2));
    });
  });

  describe("when the left Stop fails and the team chat's turn then ends", () => {
    /** @scenario "A failed Stop for the left first send is not sent again once that turn has ended" */
    it("stops only the open chat's turn on the next Stop press", async () => {
      const user = userEvent.setup();
      await failLeftStopThenOpenTeamChat({ user, inFlightTurnId: null });
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));

      // A retry goes out in the same press, before the open chat's own Stop.
      await waitFor(() => expect(stopsOf("turn-other")).toHaveLength(1));
      expect(stopsOf("turn-conv-1")).toHaveLength(1);
    });
  });

  describe("when the left Stop fails and the team chat opens with that turn still running", () => {
    /** @scenario "A failed Stop for the left first send is kept while that turn still runs" */
    it("keeps the team Stop and sends it again on the next Stop press", async () => {
      const user = userEvent.setup();
      await failLeftStopThenOpenTeamChat({ user, inFlightTurnId: "turn-conv-1" });
      expect(useLangyStore.getState().leftTurnToStop).toMatchObject({
        turnId: "turn-conv-1",
        failed: true,
      });
      // New chat because the panel marks a turn running only when the in-flight flag changes.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));

      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(2));
      await waitFor(() => expect(stopsOf("turn-other")).toHaveLength(1));
    });
  });

  describe("when the left Stop fails and the team chat's record has not named that turn yet", () => {
    /** @scenario "A failed Stop for the left first send is kept while the record has not named that turn" */
    it("keeps the team Stop and sends it again on the next Stop press", async () => {
      const user = userEvent.setup();
      await failLeftStopThenOpenTeamChat({ user, inFlightTurnId: null, isTurnInFlight: true });
      expect(useLangyStore.getState().leftTurnToStop).toMatchObject({
        turnId: "turn-conv-1",
        failed: true,
      });
      // New chat because the panel marks a turn running only when the in-flight flag changes.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));

      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(2));
      await waitFor(() => expect(stopsOf("turn-other")).toHaveLength(1));
    });
  });

  describe("when the left Stop fails and the team chat opens from an idle chat, its read still loading", () => {
    /** @scenario "A failed Stop for the left first send is kept while the team conversation's record is still loading" */
    it("keeps the team Stop through the idle chat's stand-in record, and sends it again on the next Stop press", async () => {
      const user = userEvent.setup();
      server.stopAnswer["turn-conv-1"] = () => Promise.reject(new Error("stop failed"));
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });
      await act(async () => release());
      await waitFor(() => expect(useLangyStore.getState().leftTurnToStop?.failed).toBe(true));
      await openIdleOtherChat({ user });

      server.history[TEAM_CHAT] = OWN;
      server.inFlight[TEAM_CHAT] = "turn-conv-1";
      server.placeholderFrom[TEAM_CHAT] = OTHER_CHAT;
      act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
      expect(useLangyStore.getState().activeConversationId).toBe(TEAM_CHAT);
      // The stand-in, the idle chat's record, runs nothing: it tells nothing of the team turn.
      expect(useLangyStore.getState().leftTurnToStop).toMatchObject({
        turnId: "turn-conv-1",
        failed: true,
      });

      delete server.placeholderFrom[TEAM_CHAT];
      act(() => reads.bump());
      expect(useLangyStore.getState().leftTurnToStop?.turnId).toBe("turn-conv-1");
      // New chat because the panel marks a turn running only when the in-flight flag changes.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));

      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(2));
      await waitFor(() => expect(stopsOf("turn-other")).toHaveLength(1));
    });
  });

  describe("when the left Stop fails and the team chat opens with a later turn running", () => {
    /** @scenario "A failed Stop for the left first send is dropped once another turn runs there" */
    it("drops the team Stop, so the next Stop press stops only the open chat's turn", async () => {
      const user = userEvent.setup();
      await failLeftStopThenOpenTeamChat({ user, inFlightTurnId: "turn-later" });
      await waitFor(() => expect(useLangyStore.getState().leftTurnToStop).toBeNull());
      // New chat because the panel marks a turn running only when the in-flight flag changes.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await openRunningOtherChat({ user });
      await user.click(await screen.findByRole("button", { name: "Stop" }));

      await waitFor(() => expect(stopsOf("turn-other")).toHaveLength(1));
      expect(stopsOf("turn-conv-1")).toHaveLength(1);
      expect(stopsOf("turn-later")).toEqual([]);
    });
  });

  describe("when they queue a message behind it and a page then writes a draft", () => {
    /** @scenario "A message queued behind the first send stays with it when a page writes a draft" */
    it("holds the queued message in the team chat, where Send now sends it on", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });

      seedPageDraft(createLangyAsk());
      await landHeldIds(release);

      expect(queued()).toEqual([[TEAM_CHAT, QUEUED]]);
      expect(queueHeldFor(TEAM_CHAT)).toBe(true);
      expect(requestsCarrying(QUEUED)).toEqual([]);
      // Opened, the team chat reads back its stored first message; an empty one shows no thread.
      server.history[TEAM_CHAT] = OWN;
      act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
      await user.click(await screen.findByRole("button", { name: "Send now" }));

      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(ledger()[1]).toMatchObject({
        path: "continueConversation",
        conversationId: TEAM_CHAT,
        landsIn: "team",
      });
      expect(requestsCarrying(QUEUED)).toHaveLength(1);
    });
  });

  describe("when they queue a message behind it and a page then asks a question", () => {
    /** @scenario "A message queued behind the first send stays with it when a page asks" */
    it("asks in a new private chat and holds the queued message in the team chat", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });

      act(() =>
        createLangyAsk().ask({
          question: PAGE_QUESTION,
          context: [COSTS_CONTEXT],
          askedFrom: ASKED_FROM,
        }),
      );
      await landHeldIds(release);
      await waitFor(() => expect(server.log).toHaveLength(2));
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      await finishTurn();

      expect(ledger()[1]).toMatchObject({ path: "createConversation", landsIn: "private" });
      expect(queued()).toEqual([[TEAM_CHAT, QUEUED]]);
      expect(queueHeldFor(TEAM_CHAT)).toBe(true);
      expect(requestsCarrying(QUEUED)).toEqual([]);
    });
  });

  describe("when they queue a message, then send a page's draft before the id arrives", () => {
    /** @scenario "A page's new chat keeps its own queue apart from the first send's" */
    it("sends the draft alone into a new private chat; the team chat keeps its own", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });

      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(useLangyStore.getState().draft).toBe(""));
      await landHeldIds(release);

      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(ledger()[1]).toMatchObject({
        path: "createConversation",
        landsIn: "private",
        carriesPage: true,
      });
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(queued()).toEqual([[TEAM_CHAT, QUEUED]]);
      expect(queueHeldFor(TEAM_CHAT)).toBe(true);
    });
  });

  describe("when they queue a message, a page writes a draft, and the first send fails", () => {
    /** @scenario "A message queued behind a failed first send shows as not sent in the page's chat" */
    it("shows the first and queued messages once as not sent in the page's chat, never queued there", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      await queueBehindFirstSend({ user });

      seedPageDraft(createLangyAsk());
      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());

      await waitFor(() => expect(unsent()).toEqual([OWN, QUEUED]));
      expect(queued()).toEqual([]);
      expect(queueHeldFor(null)).toBe(false);
      expect(await screen.findByText(/These weren't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent messages" })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Dismiss the unsent messages" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(server.log).toHaveLength(1);
    });
  });

  describe("when a page writes a draft, they send it, and the first send fails", () => {
    /** @scenario "A failed first send a page left keeps its words and its failure off the page's chat" */
    it("shows no failure on the page's chat and shows the team words once as not sent there", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(useLangyStore.getState().draft).toBe(""));

      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());
      // The send ends on an empty stream, which useChat finishes as ready.
      act(() => engine.set("ready"));

      expect(useLangyStore.getState().draft).toBe("");
      expect(queued()).toEqual([]);
      expect(queueHeldFor(null)).toBe(false);
      expect(screen.queryByRole("alert")).toBeNull();
      // No team conversation was made, so nothing offers a retry: the words are there to copy.
      expect(screen.queryByRole("button", { name: /try again|retry/i })).toBeNull();
      expect(unsent()).toEqual([OWN]);
      expect(await screen.findByText(/This wasn't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(requestsCarrying(OWN)).toHaveLength(1);
    });
  });

  describe("when a page writes a draft, they open a running chat, and the first send fails", () => {
    /** @scenario "A failed first send a page left leaves another open chat's running answer alone" */
    it("keeps that chat's answer running, shows the first message there as not sent, and none in a new chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(useLangyStore.getState().draft).toBe(""));
      await openRunningOtherChat({ user });
      // The page's chat had sent nothing, so its words show here as not sent, never queued.
      expect(queued()).toEqual([]);
      expect(unsent()).toEqual([expect.stringContaining("Costs doubled")]);

      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());
      // The send ends on an empty stream, which useChat finishes as ready.
      act(() => engine.set("ready"));

      expect(useLangyStore.getState().turnPhase).toBe("active");
      expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
      expect(queued()).toEqual([]);
      // What they typed is not lost: it shows here once, to copy, and is never sent here.
      expect(unsent()).toEqual([expect.stringContaining("Costs doubled"), OWN]);
      expect(screen.getByText(/These weren't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent messages" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit queued message" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(requestsCarrying(OWN)).toHaveLength(1);

      // A new chat is not the page's chat: none of the words left behind show or wait in it.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      expect(queued()).toEqual([]);
      expect(unsent()).toEqual([]);
      expect(screen.queryByText(/wasn't sent/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
    });
  });

  describe("when a page writes a draft, they send it, and they then open another chat", () => {
    /** @scenario "Words sent in a page's chat before it sent anything show as not sent in the chat opened next" */
    it("shows the page's words there once as not sent, with a way to copy them, and sends none", async () => {
      // review r5052956297
      const user = userEvent.setup();
      await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(queued()).toEqual([[null, expect.stringContaining("Costs")]]));

      await openRunningOtherChat({ user });

      expect(queued()).toEqual([]);
      expect(unsent()).toEqual([expect.stringContaining("Costs doubled")]);
      expect(screen.getByText(/Costs doubled/)).toBeInTheDocument();
      expect(screen.getByText(/This wasn't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(ledger().filter((row) => row.carriesPage)).toEqual([]);
    });
  });

  describe("when a page writes a draft, they start a new team chat whose first message waits, and a page writes again", () => {
    /** @scenario "A page's draft never joins a new team chat whose first message waits behind an older one" */
    it("puts the draft in a new private chat, so nothing of the page reaches either team chat", async () => {
      // review r5052956305
      const user = userEvent.setup();
      await sendOwnFirstMessageAndHold({ user });
      seedPageDraft(createLangyAsk());
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await user.clear(await screen.findByRole("textbox"));
      const releaseNewTeamSend = holdNextCreate();
      await typeAndSend({ user, text: TYPED });
      await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
      const newTeamChat = requestsCarrying(TYPED)[0]!.conversationId;

      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await landHeldIds(releaseNewTeamSend);

      await waitFor(() => expect(ledger().filter((row) => row.carriesPage)).toHaveLength(1));
      expectPageContentOnlyInPrivate();
      expect(server.createdAs.get(newTeamChat)).toBe("team");
      expect(ledger().filter((row) => row.conversationId === newTeamChat)).toEqual([
        expect.objectContaining({ path: "createConversation", carriesPage: false }),
      ]);
    });
  });

  describe("when words wait in the new chat and they open a running team chat", () => {
    /** @scenario "Words waiting in a new chat stay there when another chat is opened" */
    it("keeps the words with the new chat and sends none into the team chat", async () => {
      const user = userEvent.setup();
      await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });
      // The fake reads history at once, as a cached chat does: it loads in the opening render.
      await openRunningOtherChat({ user, visibility: "team" });

      expect(queued()).toEqual([]);
      expect(setAside()).toEqual([QUEUED]);

      // That answer ends: its record reads it no longer in flight.
      delete server.inFlight[OTHER_CHAT];
      act(() => reads.bump());
      await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("idle"));

      expect(server.log.filter(({ conversationId }) => conversationId === OTHER_CHAT)).toEqual([]);
      expect(queued()).toEqual([]);
      expect(setAside()).toEqual([QUEUED]);
    });
  });

  describe("when words wait in the new chat and a guided kickoff opens another chat", () => {
    /** @scenario "Words waiting in a new chat go with its first message when a guided kickoff opens another chat" */
    it("holds the words in the team chat and sends none of them", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });
      listIdleOtherChat();

      // As the guided onboarding's handover does, attached to a conversation it already has.
      act(() =>
        useLangyStore
          .getState()
          .queueGuidedKickoff({ brief: KICKOFF_BRIEF, conversationId: OTHER_CHAT }),
      );
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      expect(queued()).toEqual([]);

      await landHeldIds(release);

      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(queued()).toEqual([[TEAM_CHAT, QUEUED]]);
      expect(queueHeldFor(TEAM_CHAT)).toBe(true);
    });
  });

  describe("when words wait in the new chat and they open an older chat from Recent chats", () => {
    /** @scenario "Words waiting in a new chat go with its first message when they open an older chat" */
    it("stays on the older chat, and the team chat opens later with its words held for Send now", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });
      await openIdleOtherChat({ user });
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();

      // Opening the older chat ended this tab's wait for the send; its ids still land.
      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );

      // Header and body both show the older private chat, as the person left it.
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expect(teamMarker()).not.toBeInTheDocument();
      expect(screen.getByText("an earlier question")).toBeInTheDocument();
      expect(screen.queryByText(OWN)).not.toBeInTheDocument();
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(queued()).toEqual([[TEAM_CHAT, QUEUED]]);

      server.history[TEAM_CHAT] = OWN;
      act(() => useLangyStore.getState().selectConversation(TEAM_CHAT));
      expect(await screen.findByText(OWN)).toBeInTheDocument();
      expect(await screen.findByText(QUEUED)).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: "Send now" })).toBeEnabled();
      expect(queueHeldFor(TEAM_CHAT)).toBe(true);
      expect(requestsCarrying(QUEUED)).toEqual([]);
    });
  });

  describe("when a guided kickoff opens another chat and the first message's id then arrives", () => {
    /** @scenario "A guided kickoff during the first send goes on in its own conversation" */
    it("sends the kickoff into its own chat and notes the team chat without opening it", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      listIdleOtherChat();

      // As the guided onboarding's handover does, attached to a conversation it already has.
      act(() =>
        useLangyStore
          .getState()
          .queueGuidedKickoff({ brief: KICKOFF_BRIEF, conversationId: OTHER_CHAT }),
      );
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await landHeldIds(release);

      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expect(useLangyStore.getState().startedVisibility[TEAM_CHAT]).toBe("team");
      await waitFor(() => expect(requestsCarrying(KICKOFF_BRIEF)).toHaveLength(1));
      expect(requestsCarrying(KICKOFF_BRIEF)).toEqual([
        expect.objectContaining({ path: "continueConversation", conversationId: OTHER_CHAT }),
      ]);
      const teamChatRequests = server.log.filter(
        ({ conversationId }) => conversationId === TEAM_CHAT,
      );
      expect(teamChatRequests.map(({ path }) => path)).toEqual(["createConversation"]);
      // The kickoff's own turn runs here; nothing of the team turn's Stop rides along.
      await waitFor(() => expect(useLangyStore.getState().activeTurnId).toBe("turn-2"));
      expectNoStopLeftToSend();
      expect(screen.queryAllByText(OWN)).toEqual([]);
    });
  });

  describe("when a page adds only its context, then a draft while they are typing", () => {
    /** @scenario "A page's context never joins a chat whose first message is still sending" */
    it("adds none of the page to that chat, so none of it reaches the team chat", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      const ask = createLangyAsk();

      act(() => ask.ask({ context: [COSTS_CONTEXT] }));
      await user.type(await screen.findByRole("textbox"), TYPED);
      act(() =>
        ask.ask({ draft: PAGE_DRAFT, about: { ref: COSTS_CONTEXT.ref }, context: [COSTS_CONTEXT] }),
      );
      await landHeldIds(release);
      await typeAndSend({ user, text: "" });

      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(server.log[1]).toMatchObject({
        path: "continueConversation",
        conversationId: TEAM_CHAT,
      });
      expect(requestsCarrying(TYPED)).toHaveLength(1);
      expect(ledger().filter((row) => row.carriesPage)).toEqual([]);
    });
  });

  describe("when they start a blank new chat and a page then adds only its context", () => {
    /** @scenario "After a blank New chat during the first send, a page's context-only ask attaches nothing" */
    it("adds none of the page to the new chat, so what they send carries none of it", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));

      act(() => createLangyAsk().ask({ context: [COSTS_CONTEXT] }));
      // New chat ended this tab's wait for the send, so its ids land without a stream here.
      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(server.streams).toEqual([]);
      await typeAndSend({ user, text: TYPED });

      await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
      expect(ledger().filter((row) => row.carriesPage)).toEqual([]);
    });
  });

  describe("when a page asks, they start a new team chat, and the first send then fails", () => {
    it("keeps the words out of the new team chat's queue", async () => {
      // review r5043602800
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      await waitFor(() =>
        expect(useLangyStore.getState().awaitingFirstSend?.leftForPage).toBe(true),
      );

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await act(async () => fail());

      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());
      expect(queued()).not.toContainEqual([null, OWN]);
    });
  });

  describe("when they press New chat during a first send that then aborts", () => {
    /** @scenario "A first message that ends after New chat leaves nothing waiting, so the next team chat's first message keeps its protection" */
    it(
      "leaves no first send waiting, so a later page ask keeps nothing and the next team chat's words and Stop stay its own",
      { timeout: 15_000 },
      async () => {
        // review r5043602808, thread IfmbG
        const user = userEvent.setup({ delay: null });
        await openNewTeamChat();
        let abort!: (error: Error) => void;
        server.holdNextCreate = new Promise<void>((_resolve, reject) => {
          abort = reject;
        });
        await typeAndSend({ user, text: OWN });
        await waitFor(() => expect(server.log).toHaveLength(1));

        await user.click(screen.getByRole("button", { name: "New chat" }));
        await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
        await act(async () => abort(Object.assign(new Error("aborted"), { name: "AbortError" })));
        await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());
        seedPageDraft(createLangyAsk());
        expect(useLangyStore.getState().awaitingFirstSend).toBeNull();

        // The next new team chat's first send is recorded, so a page draft leaves it to its chat.
        await user.click(screen.getByRole("button", { name: "New chat" }));
        await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
        await user.clear(await screen.findByRole("textbox"));
        const release = holdNextCreate();
        await typeAndSend({ user, text: TYPED });
        await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
        const teamChat = requestsCarrying(TYPED)[0]!.conversationId;
        expect(useLangyStore.getState().awaitingFirstSend).toMatchObject({
          text: TYPED,
          visibility: "team",
          leftForPage: false,
        });

        await stopOnPageChat({ user });
        expect(useLangyStore.getState().awaitingFirstSend).toMatchObject({
          text: TYPED,
          leftForPage: true,
          stopPending: true,
        });
        expect(screen.queryAllByText(TYPED)).toEqual([]);
        expect(server.stops).toEqual([]);
        await landHeldIds(release);

        await expectOnlyTheTeamTurnStopped({ teamChat });
        expect(useLangyStore.getState().activeConversationId).toBeNull();
        expect(useLangyStore.getState().startedVisibility[teamChat]).toBe("team");
        expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
        await typeAndSend({ user, text: "" });
        await waitFor(() => expect(ledger().filter((row) => row.carriesPage)).toHaveLength(1));
        expectPageContentOnlyInPrivate();
        expect(
          ledger().filter((row) => row.conversationId === teamChat && row.carriesPage),
        ).toEqual([]);
        expect(requestsCarrying(TYPED)).toEqual([
          expect.objectContaining({ path: "createConversation", conversationId: teamChat }),
        ]);
      },
    );
  });

  describe("when a page leaves it, a new chat replaces the page's, and the first send fails", () => {
    /** @scenario "A failed first send's words show as not sent once a new chat replaced the page's" */
    it("shows its words once as not sent, never queueing or sending them in the new chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      const firstSendId = useLangyStore.getState().awaitingFirstSend!.id;
      seedPageDraft(createLangyAsk());
      await waitFor(() =>
        expect(useLangyStore.getState().awaitingFirstSend?.leftForPage).toBe(true),
      );

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());

      expect(queued()).toEqual([]);
      expect(useLangyMessageQueue.getState().behindLeftFirstSend).not.toContainEqual(
        expect.objectContaining({ conversationId: firstSendKey(firstSendId) }),
      );
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(unsent()).toEqual([OWN]);
      expect(await screen.findByText(/This wasn't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
      expect(requestsCarrying(OWN)).toHaveLength(1);
    });
  });

  describe("when they press New chat, a page then writes a draft, and the first send fails", () => {
    /** @scenario "A failed first send left by New chat keeps its words out of a page's private chat" */
    it("queues and sends none of the team chat's words or queue in the page's private chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      await queueBehindFirstSend({ user });

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      seedPageDraft(createLangyAsk());
      await waitFor(() =>
        expect(useLangyStore.getState().awaitingFirstSend?.leftForPage).toBe(true),
      );
      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());

      expect(useLangyStore.getState().draft).toBe(PAGE_DRAFT);
      expect(queued()).toEqual([]);
      expect(queueHeldFor(null)).toBe(false);
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      // Shown once as not sent, to copy, never as the private chat's own queue.
      expect(unsent()).toEqual([OWN, QUEUED]);
      expect(await screen.findByText(/These weren't sent/)).toBeInTheDocument();

      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(server.log).toHaveLength(2));
      expect(server.log[1]).toMatchObject({
        path: "createConversation",
        input: { visibility: "private" },
      });
      expect(requestsCarrying(OWN)).toHaveLength(1);
      expect(requestsCarrying(QUEUED)).toEqual([]);
    });
  });

  describe("when words wait in the new chat, they open another chat, and the first send fails", () => {
    /** @scenario "A failed first send's words show once as not sent in the chat the person opened" */
    it("shows the first message and the queued words there as not sent, sends none, and drops them on New chat", async () => {
      const user = userEvent.setup();
      const fail = await sendOwnFirstMessageAndHold({ user, holdFirstCreate: failNextCreate });
      await queueBehindFirstSend({ user });
      await openIdleOtherChat({ user });
      expect(setAside()).toEqual([QUEUED]);
      await act(async () => fail());

      await waitFor(() => expect(unsent()).toEqual([OWN, QUEUED]));
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expect(screen.getByText(/These weren't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent messages" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send now" })).not.toBeInTheDocument();
      expect(setAside()).toEqual([]);
      expect(queued()).toEqual([]);
      expect(useLangyStore.getState().draft).toBe("");

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      expect(unsent()).toEqual([]);
      expect(screen.queryByText(QUEUED)).not.toBeInTheDocument();
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(requestsCarrying(OWN)).toHaveLength(1);
    });
  });

  describe("when they start a new team chat, the first message's id arrives, and a page then writes a draft", () => {
    /** @scenario "A first message left by New chat is forgotten once its id arrives" */
    it("waits for that first message no more, so the next team chat's first message is the one waiting", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      // New chat ended this tab's wait for the send, so its ids land without a stream here.
      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );

      seedPageDraft(createLangyAsk());
      expect(useLangyStore.getState().awaitingFirstSend).toBeNull();

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await user.clear(await screen.findByRole("textbox"));
      holdNextCreate();
      await typeAndSend({ user, text: TYPED });

      await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
      expect(useLangyStore.getState().awaitingFirstSend).toMatchObject({
        text: TYPED,
        visibility: "team",
        leftForPage: false,
      });
    });
  });
});

describe("given a private chat's first message is still waiting for its ids", () => {
  /** A new private chat, its first message sent and held; returns its release and its chat. */
  async function sendPrivateFirstAndHold({ user }: { user: ReturnType<typeof userEvent.setup> }) {
    await openNewTeamChat();
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
    const release = holdNextCreate();
    await typeAndSend({ user, text: PRIVATE_FIRST });
    await waitFor(() => expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1));
    return { release, privateChat: requestsCarrying(PRIVATE_FIRST)[0]!.conversationId };
  }

  /** A team chat's last answer failed, as its durable record reads it back. */
  const FAILED_ANSWER = JSON.stringify({ code: "langy_dispatch_rejected" });

  /** The failure a chat's record reads back shows on screen, and with it the draft restore runs. */
  const failureShows = () => waitFor(() => expect(screen.queryAllByRole("alert")).not.toEqual([]));

  /** Nothing of the private chat's words is in the open chat's composer or queue. */
  function expectNoPrivateWordsHere() {
    expect(useLangyStore.getState().draft).not.toContain(PRIVATE_FIRST);
    expect(queued()).toEqual([]);
    expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1);
  }

  describe("when they open a team chat whose last answer failed", () => {
    /** @scenario "Words sent in a private chat never come back in another chat's composer" */
    it("gives none of the private chat's words to the team chat's composer or queue", async () => {
      // review r5052956296
      const user = userEvent.setup();
      await sendPrivateFirstAndHold({ user });
      expect(screen.queryAllByRole("alert")).toEqual([]);
      listRunningOtherChat({ visibility: "team" });
      delete server.inFlight[OTHER_CHAT];
      server.lastError[OTHER_CHAT] = FAILED_ANSWER;

      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      );
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await failureShows();

      expectNoPrivateWordsHere();
    });
  });

  describe("when they open a running team chat, the private ids arrive, and its answer then fails", () => {
    /** @scenario "Words sent in a private chat never come back in another chat's composer" */
    it("gives none of the private chat's words to the team chat's composer or queue", async () => {
      // review r5052956296
      const user = userEvent.setup();
      const { release, privateChat } = await sendPrivateFirstAndHold({ user });
      await openRunningOtherChat({ user, visibility: "team" });
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[privateChat]).toBe(true),
      );
      expect(screen.queryAllByRole("alert")).toEqual([]);

      delete server.inFlight[OTHER_CHAT];
      server.lastError[OTHER_CHAT] = FAILED_ANSWER;
      act(() => reads.bump());
      await failureShows();

      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      expectNoPrivateWordsHere();
    });
  });

  describe("when words wait behind it, they open a team chat, the private send fails, and they send there", () => {
    /** Whether this device's storage, which another tab or person could read back, holds `text`. */
    const deviceStorageHolds = (text: string) =>
      [window.localStorage, window.sessionStorage].some((storage) =>
        Object.keys(storage).some((key) => (storage.getItem(key) ?? "").includes(text)),
      );

    /** The text of the last user message a request carries: the words of that one send. */
    const lastUserText = (input: TurnInput) => {
      const last = ((input.messages ?? []) as UIMessage[]).findLast(({ role }) => role === "user");
      return (last?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []));
    };

    /** @scenario "A private chat's words shown as not sent in a team chat stay out of that team chat" */
    it("shows them as not sent in this tab alone, keeps none with the team chat, and sends only the new words", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      const fail = failNextCreate();
      await typeAndSend({ user, text: PRIVATE_FIRST });
      await waitFor(() => expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1));
      await queueBehindFirstSend({ user });
      listRunningOtherChat({ visibility: "team" });
      delete server.inFlight[OTHER_CHAT];
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(
        await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }),
      );
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await act(async () => fail());

      await waitFor(() => expect(unsent()).toEqual([PRIVATE_FIRST, QUEUED]));
      expect(screen.getByText(/These weren't sent/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy the unsent messages" })).toBeInTheDocument();
      expect(requestsCarrying(PRIVATE_FIRST)).toEqual([
        expect.objectContaining({
          path: "createConversation",
          input: expect.objectContaining({ visibility: "private" }),
        }),
      ]);
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(server.log.filter(({ conversationId }) => conversationId === OTHER_CHAT)).toEqual([]);
      expect(deviceStorageHolds(PRIVATE_FIRST) || deviceStorageHolds(QUEUED)).toBe(false);
      expect(queued()).toEqual([]);
      expect(setAside()).toEqual([]);
      expect(queueHeldFor(OTHER_CHAT)).toBe(false);
      const composer = await screen.findByRole("textbox");
      expect(useLangyStore.getState().draft).not.toMatch(/private question|support project/);
      const shown = "value" in composer ? String(composer.value) : (composer.textContent ?? "");
      expect(shown).not.toMatch(/private question|support project/);

      await user.clear(composer);
      await typeAndSend({ user, text: OTHER_QUESTION });

      await waitFor(() => expect(requestsCarrying(OTHER_QUESTION)).toHaveLength(1));
      const [sent] = requestsCarrying(OTHER_QUESTION);
      expect(sent).toMatchObject({ path: "continueConversation", conversationId: OTHER_CHAT });
      expect(lastUserText(sent!.input)).toEqual([OTHER_QUESTION]);
      expect(requestsCarrying(QUEUED)).toEqual([]);
      expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1);
    });
  });

  describe("when they start a team chat whose send settles before the private ids arrive", () => {
    /** @scenario "A first message's late ids never open its chat over the one on screen" */
    it("stays on the team chat and only notes the private chat as theirs", async () => {
      // review 5042151063
      const user = userEvent.setup();
      const { release, privateChat } = await sendPrivateFirstAndHold({ user });
      // New chat ends this tab's wait for the private send; its create still answers, late.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /New team conversation/ }));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(requestsCarrying(OWN)).toHaveLength(1));
      const teamChat = requestsCarrying(OWN)[0]!.conversationId;
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(teamChat));
      await finishTurn();

      await act(async () => release());
      await waitFor(() =>
        expect(useLangyStore.getState().startedVisibility[privateChat]).toBe("private"),
      );

      expect(server.createdAs.get(teamChat)).toBe("team");
      expect(useLangyStore.getState().activeConversationId).toBe(teamChat);
      expect(useLangyStore.getState().unconfirmedConversations[privateChat]).toBe(true);
      expect(screen.queryByText(PRIVATE_FIRST)).not.toBeInTheDocument();
    });
  });

  describe("when the kind on screen changes before its ids arrive", () => {
    /** @scenario "A new chat is recorded as the kind it was sent as" */
    it("records the chat as private, the kind it was sent as", async () => {
      const user = userEvent.setup();
      const { release, privateChat } = await sendPrivateFirstAndHold({ user });
      const recorded: string[] = [];
      const unsubscribe = useLangyStore.subscribe(({ startedVisibility }) => {
        const kind = startedVisibility[privateChat];
        if (kind && recorded.at(-1) !== kind) recorded.push(kind);
      });

      act(() => useLangyStore.getState().setDraftVisibility("team"));
      await landHeldIds(release);
      unsubscribe();

      expect(server.createdAs.get(privateChat)).toBe("private");
      expect(useLangyStore.getState().activeConversationId).toBe(privateChat);
      expect(recorded).toEqual(["private"]);
    });
  });
});

describe("given a send in an older chat is still waiting for its ids", () => {
  describe("when a board starts a new chat before the ids arrive", () => {
    /** @scenario "Leaving a chat stops its send, so its late ids never open it" */
    it("stops that send and stays on the board's new chat once the ids arrive", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      await openIdleOtherChat({ user });
      const release = holdNextContinue();
      await typeAndSend({ user, text: OTHER_QUESTION });
      await waitFor(() => expect(requestsCarrying(OTHER_QUESTION)).toHaveLength(1));

      act(() =>
        useLangyStore.getState().startChatAbout({
          title: "Costs",
          intro: "Ask about this board.",
          topic: "costs",
          questions: [],
        }),
      );
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await act(async () => release());

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().activeTurnId).toBeNull();
      expect(queued()).toEqual([]);
    });
  });
});

describe("given a guided kickoff's first message in a new chat is still waiting for its id", () => {
  describe("when they start a new private chat and its first message's id arrives first", () => {
    /** @scenario "A guided kickoff learns only the conversation its own message made" */
    it("tells the guided onboarding only the kickoff's own conversation, never the private chat", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const named = vi.fn();
      const releaseKickoff = holdNextCreate();
      act(() =>
        useLangyStore
          .getState()
          .queueGuidedKickoff({ brief: KICKOFF_BRIEF, onConversationNamed: named }),
      );
      await waitFor(() => expect(requestsCarrying(KICKOFF_BRIEF)).toHaveLength(1));
      const kickoffChat = requestsCarrying(KICKOFF_BRIEF)[0]!.conversationId;

      // New chat stops this tab's stream, which useChat ends as ready.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await typeAndSend({ user, text: PRIVATE_FIRST });
      await waitFor(() => expect(requestsCarrying(PRIVATE_FIRST)).toHaveLength(1));
      // The private question's ids have landed once its send is done.
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      expect(named).not.toHaveBeenCalled();

      await act(async () => releaseKickoff());
      await waitFor(() => expect(named).toHaveBeenCalled());
      expect(named.mock.calls).toEqual([[kickoffChat]]);
    });
  });
});

describe("given a team chat's first send and a page chat's first send both wait for their ids", () => {
  const COMMAND_BAR_QUESTION = "how many traces failed today?";
  type Landing = "team chat" | "page chat" | "command bar chat";
  type Row = { order: Landing[]; pageChat: "lands" | "fails" };

  /**
   * The team send waits; New chat ends this tab's wait for it, a page asks there, and that
   * question's create waits too, with words queued behind it. The command bar then asks.
   */
  async function bothFirstSendsWaitThenCommandBarAsks({
    user,
    pageChat,
    holdCommandBarSend,
  }: {
    user: ReturnType<typeof userEvent.setup>;
    pageChat: Row["pageChat"];
    holdCommandBarSend: boolean;
  }) {
    const answerTeamSend = await sendOwnFirstMessageAndHold({ user });
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
    await waitFor(() => expect(engine.read()).toBe("ready"));
    const answerPageSend = pageChat === "lands" ? holdNextCreate() : failNextCreate();
    act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
    await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
    const pageChatId = requestsCarrying(PAGE_QUESTION)[0]!.conversationId;
    await queueBehindFirstSend({ user });

    act(() => useLangyStore.getState().askLangy(COMMAND_BAR_QUESTION));
    const answerCommandBarSend = holdCommandBarSend ? holdNextCreate() : null;
    return { answerTeamSend, answerPageSend, answerCommandBarSend, pageChatId };
  }

  /** A send this tab no longer shows ends on an empty stream, which useChat finishes as ready. */
  async function emptyStreamEnds() {
    await waitFor(() => expect(engine.read()).toBe("streaming"));
    act(() => engine.set("ready"));
  }

  const commandBarChat = () => requestsCarrying(COMMAND_BAR_QUESTION)[0]?.conversationId;

  type Sends = Awaited<ReturnType<typeof bothFirstSendsWaitThenCommandBarAsks>>;

  /** How the page chat's create settles in a row: its ids land, or the create fails. */
  const pageChatSettles: Record<Row["pageChat"], (pageChatId: string) => Promise<void>> = {
    lands: (pageChatId) =>
      waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[pageChatId]).toBe(true),
      ),
    fails: (pageChatId) => waitFor(() => expect(server.failedCreates).toContain(pageChatId)),
  };

  const landings: Record<
    Landing,
    (args: { sends: Sends; pageChat: Row["pageChat"] }) => Promise<void>
  > = {
    "team chat": async ({ sends }) => {
      await act(async () => sends.answerTeamSend());
      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
    },
    "page chat": async ({ sends, pageChat }) => {
      await act(async () => sends.answerPageSend());
      await pageChatSettles[pageChat](sends.pageChatId);
      await emptyStreamEnds();
    },
    "command bar chat": async ({ sends }) => {
      await waitFor(() => expect(requestsCarrying(COMMAND_BAR_QUESTION)).toHaveLength(1));
      await act(async () => sends.answerCommandBarSend?.());
      await waitFor(() =>
        expect(useLangyStore.getState().activeConversationId).toBe(commandBarChat()),
      );
    },
  };

  /**
   * Lands the row's sends in its order and checks what every row shares: the open chat never
   * changes, and each question stays with its own chat. Returns the page chat's id.
   */
  async function landInOrderAndCheckEachChat({ order, pageChat }: Row) {
    const user = userEvent.setup({ delay: null });
    const sends = await bothFirstSendsWaitThenCommandBarAsks({
      user,
      pageChat,
      holdCommandBarSend: order.includes("command bar chat"),
    });
    const shown: (string | null)[] = [];
    const unsubscribe = useLangyStore.subscribe((state, previous) => {
      if (state.activeConversationId !== previous.activeConversationId) {
        shown.push(state.activeConversationId);
      }
    });
    // The command bar's chat shows nothing of the page chat it replaced.
    await waitFor(() => expect(screen.queryByText(PAGE_QUESTION)).toBeNull());
    expect(queued()).toEqual([]);

    for (const landing of order) await landings[landing]({ sends, pageChat });
    await waitFor(() => expect(requestsCarrying(COMMAND_BAR_QUESTION)).toHaveLength(1));
    await waitFor(() =>
      expect(useLangyStore.getState().activeConversationId).toBe(commandBarChat()),
    );
    await finishTurn();
    unsubscribe();

    // Only the command bar's own chat was ever opened: no late ids moved the panel.
    expect(shown).toEqual([commandBarChat()]);
    expect(requestsCarrying(COMMAND_BAR_QUESTION)).toEqual([
      expect.objectContaining({
        path: "createConversation",
        input: expect.objectContaining({ visibility: "private" }),
      }),
    ]);
    expect([TEAM_CHAT, sends.pageChatId]).not.toContain(commandBarChat());
    expect(requestsCarrying(PAGE_QUESTION)).toEqual([
      expect.objectContaining({ path: "createConversation", conversationId: sends.pageChatId }),
    ]);
    expect(requestsCarrying(OWN)).toEqual([
      expect.objectContaining({ path: "createConversation", conversationId: TEAM_CHAT }),
    ]);
    expect(requestsCarrying(QUEUED)).toEqual([]);
    const store = useLangyStore.getState();
    expect(store.unconfirmedConversations[TEAM_CHAT]).toBe(true);
    expect(store.startedVisibility[TEAM_CHAT]).toBe("team");
    return sends.pageChatId;
  }

  const rows: Row[] = [
    { order: ["team chat", "page chat"], pageChat: "lands" },
    { order: ["page chat", "team chat"], pageChat: "lands" },
    { order: ["team chat", "page chat"], pageChat: "fails" },
    { order: ["page chat", "team chat"], pageChat: "fails" },
    // The command bar's question waits on the page chat's send, so it can only go out after it.
    { order: ["team chat", "page chat", "command bar chat"], pageChat: "lands" },
    { order: ["page chat", "team chat", "command bar chat"], pageChat: "lands" },
    { order: ["page chat", "command bar chat", "team chat"], pageChat: "lands" },
    { order: ["page chat", "command bar chat", "team chat"], pageChat: "fails" },
  ];

  describe.each(rows.filter((row) => row.pageChat === "lands"))(
    "when the command bar asks and $order land in that order, the page chat's $pageChat",
    (row) => {
      /** @scenario "Ids that land late never change the open chat, and a waiting question goes only to the chat it was asked in" */
      it("never changes the open chat, keeps each question in its own chat, and holds the queued words in the page chat", async () => {
        const pageChatId = await landInOrderAndCheckEachChat(row);

        const store = useLangyStore.getState();
        expect(queued()).toEqual([[pageChatId, QUEUED]]);
        expect(queueHeldFor(pageChatId)).toBe(true);
        expect(store.startedVisibility[pageChatId]).toBe("private");
        expect(unsent()).toEqual([]);
      });
    },
  );

  describe.each(rows.filter((row) => row.pageChat === "fails"))(
    "when the command bar asks and $order land in that order, the page chat's $pageChat",
    (row) => {
      /** @scenario "Ids that land late never change the open chat, and a waiting question goes only to the chat it was asked in" */
      it("never changes the open chat, keeps each question in its own chat, and shows the page chat's words as not sent", async () => {
        await landInOrderAndCheckEachChat(row);

        expect(queued()).toEqual([]);
        expect(unsent()).toEqual([PAGE_QUESTION, QUEUED]);
      });
    },
  );
});

describe("given a team chat is open", () => {
  describe("when the command bar asks a question", () => {
    /** @scenario "A question asked from the command bar while a team chat is open starts a private chat" */
    it("starts the question's new chat as private, and creates it as private", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await landHeldIds(release);
      expect(useLangyStore.getState().activeConversationId).toBe(TEAM_CHAT);
      expect(server.createdAs.get(TEAM_CHAT)).toBe("team");

      act(() => useLangyStore.getState().askLangy(PAGE_QUESTION));

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draftVisibility).toBe("private");
      await waitFor(() => expect(requestsCarrying(PAGE_QUESTION)).toHaveLength(1));
      expect(requestsCarrying(PAGE_QUESTION)).toEqual([
        expect.objectContaining({
          path: "createConversation",
          input: expect.objectContaining({ visibility: "private" }),
        }),
      ]);
      expect(server.createdAs.get(requestsCarrying(PAGE_QUESTION)[0]!.conversationId)).toBe(
        "private",
      );
    });
  });
});
