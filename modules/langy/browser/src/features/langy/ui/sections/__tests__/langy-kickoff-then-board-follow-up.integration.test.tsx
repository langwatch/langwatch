/**
 * A board's questions and a guided kickoff, in either order: the board's follow-up starts its
 * own chat or continues the board's, never the kickoff's chat.
 * @vitest-environment jsdom
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
                  lastError: null,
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

const BOARD_QUESTION = "Why did costs double this week?";
const FOLLOW_UP = "And which model drove it?";
const KICKOFF_BRIEF = "Guided onboarding kickoff. Path: llmops";
/** Where a board's questions are asked from, as `board-langy.ts` keys them. */
const ASKED_FROM = "dashboard:board-costs";
/**
 * How the board question's held first send ends: each ending must leave the kickoff its own chat.
 */
type FirstSendEnding = "with its ids" | "in a failure";

/** The fake server: every create mints its own id; a held create answers when told to. */
const server = {
  seq: 0,
  holdNextCreate: null as Promise<void> | null,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  stops: [] as StopInput[],
  stopAnswer: {} as Record<string, () => Promise<unknown>>,
  history: {} as Record<string, string>,
  inFlight: {} as Record<string, string | null>,
  placeholderFrom: {} as Record<string, string>,
  listed: [] as LangyConversationListItemDto[],
  streams: [] as { conversationId: string; turnId: string }[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : null;
  if (isCreate) server.holdNextCreate = null;
  if (hold) await hold;
  return { conversationId: id, turnId: isCreate ? `turn-${id}` : `turn-${++server.seq}` };
}

/** Holds the next create until it is answered with its ids or with a failure. */
function holdNextCreate(): { answer: () => void; fail: () => void } {
  let answer!: () => void;
  let fail!: () => void;
  server.holdNextCreate = new Promise<void>((resolve, reject) => {
    answer = () => resolve();
    fail = () => reject(new Error("The server could not start the turn"));
  });
  return { answer, fail };
}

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

/** The held first send ends as `ending` says, and the engine is idle again. */
async function endHeldFirstSend({
  held,
  ending,
}: {
  held: { answer: () => void; fail: () => void };
  ending: FirstSendEnding;
}) {
  await act(async () => (ending === "with its ids" ? held.answer() : held.fail()));
  // Left for the kickoff, the send's ids or failure both come back as an empty stream, never a
  // throw. useChat then goes "ready" (ai 6.0.217 dist/index.mjs: "streaming" is set only in a
  // chunk's write at 13801, "ready" once the stream is read at 13831); this fake only marks a
  // returned stream "streaming", so the empty stream's end is played here.
  await waitFor(() => expect(engine.read()).toBe("streaming"));
  await finishTurn();
}

beforeEach(() => {
  Object.assign(server, {
    seq: 0,
    holdNextCreate: null,
    log: [],
    stops: [],
    stopAnswer: {},
    history: {},
    inFlight: {},
    placeholderFrom: {},
    listed: [],
    streams: [],
  });
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  chatStop.mockReset();
  chatStop.mockImplementation(chatStopLikeUseChat);
  sendThroughTransport();
  engine.set("ready");
  engine.setMessages([]);
  engine.setError(undefined);
  window.localStorage.clear();
  useLangyMessageQueue.setState({ messages: [], held: {} });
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
    pendingPrompt: null,
    pendingPromptContinues: false,
    pendingKickoff: null,
    askOrigin: null,
  });
});

afterEach(() => {
  cleanup();
});

type BoardAsk = ReturnType<typeof createLangyAsk>;
type LoggedRequest = (typeof server.log)[number];

const queueKickoff = () =>
  act(() => useLangyStore.getState().queueGuidedKickoff({ brief: KICKOFF_BRIEF }));

/** The queued kickoff goes out once the panel is idle, and its turn ends. */
async function kickoffSent(): Promise<LoggedRequest> {
  await waitFor(() => expect(requestsCarrying(KICKOFF_BRIEF)).toHaveLength(1));
  const [kickoff] = requestsCarrying(KICKOFF_BRIEF);
  await waitFor(() =>
    expect(useLangyStore.getState().activeConversationId).toBe(kickoff!.conversationId),
  );
  await finishTurn();
  return kickoff!;
}

/** The board asks `question` and its request goes out; its turn ends when it opened one. */
async function askFromBoard({
  board,
  question,
}: {
  board: BoardAsk;
  question: string;
}): Promise<LoggedRequest> {
  act(() => board.ask({ question, askedFrom: ASKED_FROM }));
  await waitFor(() => expect(requestsCarrying(question)).toHaveLength(1));
  const [request] = requestsCarrying(question);
  await waitFor(() =>
    expect(useLangyStore.getState().activeConversationId).toBe(request!.conversationId),
  );
  await finishTurn();
  return request!;
}

/** The board's `question` goes out once, its turn left running. */
async function questionSent({ question }: { question: string }) {
  await waitFor(() => expect(requestsCarrying(question)).toHaveLength(1));
}

/** The kickoff sends only on an idle engine. */
function kickoffHeldWhileBusy() {
  expect(requestsCarrying(KICKOFF_BRIEF)).toEqual([]);
}

/** What each order leaves to check: the kickoff, the board's first create and its follow-up. */
type Asked = { kickoff: LoggedRequest; boardStart: LoggedRequest; followUp: LoggedRequest };

/**
 * The board asks while its first create is held, a kickoff queues, then the create ends.
 * The `ending` is how that held create finishes: with its ids, or in a failure.
 */
const heldBoardQuestionThenKickoff = (ending: FirstSendEnding) => ({
  order: `held board ask, kickoff, ends ${ending === "with its ids" ? "with ids" : "failed"}`,
  followUpPath: "createConversation",
  run: async (board: BoardAsk): Promise<Asked> => {
    const firstSend = holdNextCreate();
    act(() => board.ask({ question: BOARD_QUESTION, askedFrom: ASKED_FROM }));
    await questionSent({ question: BOARD_QUESTION });
    queueKickoff();
    kickoffHeldWhileBusy();
    await endHeldFirstSend({ held: firstSend, ending });
    const kickoff = await kickoffSent();
    // The held question never opened a chat, so the follow-up is the board's first.
    const followUp = await askFromBoard({ board, question: FOLLOW_UP });
    return { kickoff, boardStart: followUp, followUp };
  },
});

describe.each([
  heldBoardQuestionThenKickoff("with its ids"),
  heldBoardQuestionThenKickoff("in a failure"),
  {
    order: "a kickoff, then a board question",
    followUpPath: "continueConversation",
    run: async (board: BoardAsk): Promise<Asked> => {
      queueKickoff();
      const kickoff = await kickoffSent();
      const boardStart = await askFromBoard({ board, question: BOARD_QUESTION });
      const followUp = await askFromBoard({ board, question: FOLLOW_UP });
      return { kickoff, boardStart, followUp };
    },
  },
])("given $order", ({ followUpPath, run }) => {
  describe("when the board asks again within the follow-up window", () => {
    /** @scenario "A board's follow-up question starts its own chat, not the kickoff's" */
    it("starts its own chat for the board's questions", async () => {
      renderPanel();
      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
      expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();

      const { kickoff, boardStart, followUp } = await run(createLangyAsk());

      expect(kickoff).toMatchObject({ path: "createConversation", input: { visibility: "team" } });
      expect(boardStart).toMatchObject({
        path: "createConversation",
        input: { visibility: "private" },
      });
      expect(boardStart.conversationId).not.toBe(kickoff.conversationId);
      expect(followUp).toMatchObject({
        path: followUpPath,
        conversationId: boardStart.conversationId,
      });
      expect(
        server.log.filter(({ conversationId }) => conversationId === kickoff.conversationId),
      ).toEqual([kickoff]);
    });
  });
});
