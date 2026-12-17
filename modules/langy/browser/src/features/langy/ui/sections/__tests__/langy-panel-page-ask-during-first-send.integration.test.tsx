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
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  stops: [] as StopInput[],
  /** How the server answers a turn's stop, when not with a plain ok. */
  stopAnswer: {} as Record<string, () => Promise<unknown>>,
  /** What a conversation's stored history reads back as, once a test has it persisted. */
  history: {} as Record<string, string>,
  /** The turn the durable record has in flight for a conversation; null before it names one. */
  inFlight: {} as Record<string, string | null>,
  /** The person's chats in Recent chats. */
  listed: [] as LangyConversationListItemDto[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  if (isCreate) server.createdAs.set(id, input.visibility ?? "(none)");
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : null;
  if (isCreate) server.holdNextCreate = null;
  if (hold) await hold;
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

/** What waits in the queue, as [the conversation it waits for, its text]. */
const queued = () => {
  const { messages } = useLangyMessageQueue.getState();
  return messages.map(({ conversationId, text }) => [conversationId, text]);
};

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
    engine.set("submitted");
    try {
      await transportRef.current!.sendMessages({
        trigger: "submit-message",
        chatId: "chat-1",
        messageId: undefined,
        abortSignal: undefined,
        messages: [sent],
      });
      engine.set("streaming");
    } catch (error) {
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

/**
 * Opens the other chat, its answer long finished, and sends there. Opening stops this tab's
 * stream, which useChat ends as ready, so the send truly goes out; returns that chat's turn.
 */
async function sendInIdleOtherChat({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  listRunningOtherChat();
  delete server.inFlight[OTHER_CHAT];
  chatStop.mockImplementation(() => engine.set("ready"));
  await user.click(screen.getByRole("button", { name: "Recent chats" }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${OTHER_CHAT_TITLE}`) }));
  await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
  await waitFor(() => expect(engine.read()).toBe("ready"));
  await user.clear(await screen.findByRole("textbox"));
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
async function expectOnlyTheTeamTurnStopped() {
  await waitFor(() => expect(server.stops).toHaveLength(1));
  await waitFor(expectNoStopLeftToSend);
  expect(server.stops).toEqual([
    expect.objectContaining({ conversationId: TEAM_CHAT, turnId: "turn-conv-1" }),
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
  const release = holdNextCreate();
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
  server.log = [];
  server.stops = [];
  server.stopAnswer = {};
  server.history = {};
  server.inFlight = {};
  server.listed = [];
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  chatStop.mockReset();
  sendThroughTransport();
  engine.set("ready");
  engine.setMessages([]);
  engine.setError(undefined);
  window.localStorage.clear();
  useLangyMessageQueue.setState({ messages: [], held: {} });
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
      expectTeamChatGetsNothingFromPage();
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
      expect(teamMarker()).toBeNull();
      await expectTeamChatWearsTeamMarker();
    });
  });

  describe("when a page writes a draft for them and the team chat's id arrives", () => {
    /** @scenario A team conversation left by a page's new chat keeps its Team marker */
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
    /** @scenario A retried first message leaves a page draft to its own private chat */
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
    /** @scenario A Stop pressed during the first send still stops it when a page writes a draft */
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
    /** @scenario A Stop pressed during the first send still stops it when a page asks a question */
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
    /** @scenario Stop stays available for the waiting first send after a page writes a draft */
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
    /** @scenario A Stop pressed on the page's chat survives a page question */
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
    /** @scenario A Stop pressed on the page's chat survives opening another chat */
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
    it("stays on that chat and stops the team chat's turn once its id arrives", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });

      await sendInIdleOtherChat({ user });
      await act(async () => release());

      await waitFor(() =>
        expect(useLangyStore.getState().unconfirmedConversations[TEAM_CHAT]).toBe(true),
      );
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);
      await waitFor(() => expect(stopsOf("turn-conv-1")).toHaveLength(1));
      await waitFor(expectNoStopLeftToSend);
      expect(stopsOf("turn-conv-1")).toHaveLength(1);
    });
  });

  describe("when a page writes a draft, then they open another chat and send there", () => {
    /** @scenario A first send a page left stays left when they send in another chat */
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

  describe("when they press Stop on the page's chat and then start a new chat", () => {
    /** @scenario A Stop pressed on the page's chat survives starting a new chat */
    it("stops the team chat's turn once its id arrives; the new chat stays open", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await stopOnPageChat({ user });

      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      await landHeldIds(release);

      await expectOnlyTheTeamTurnStopped();
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe("");
    });
  });

  describe("when the left Stop fails while another chat is Stopping", () => {
    /** @scenario A failed Stop for the left first send leaves the open chat's Stop alone */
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
    /** @scenario A failed Stop for the left first send is not sent again once that turn has ended */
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
    /** @scenario A failed Stop for the left first send is kept while that turn still runs */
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
    /** @scenario A failed Stop for the left first send is kept while the record has not named that turn */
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

  describe("when the left Stop fails and the team chat opens with a later turn running", () => {
    /** @scenario A failed Stop for the left first send is dropped once another turn runs there */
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
    /** @scenario A message queued behind the first send stays with it when a page writes a draft */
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
    /** @scenario A message queued behind the first send stays with it when a page asks */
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
    /** @scenario A page's new chat keeps its own queue apart from the first send's */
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
    /** @scenario A message queued behind a failed first send comes back held to the page's chat */
    it("hands the queued message back to the page's chat, held for Send now", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      await queueBehindFirstSend({ user });

      seedPageDraft(createLangyAsk());
      await act(async () => fail());
      await waitFor(() => expect(useLangyStore.getState().awaitingFirstSend).toBeNull());

      await waitFor(() => expect(queued()).toContainEqual([null, QUEUED]));
      expect(queueHeldFor(null)).toBe(true);
      expect(server.log).toHaveLength(1);
    });
  });

  describe("when a page writes a draft, they send it, and the first send fails", () => {
    /** @scenario A failed first send a page left keeps its words and its failure off the page's chat */
    it("shows no failure on the page's chat and holds the team words for Send now", async () => {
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
      expect(queued()).toContainEqual([null, OWN]);
      expect(queueHeldFor(null)).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();
      // No team conversation was made, so nothing offers a retry: Send now sends the words again.
      expect(screen.queryByRole("button", { name: /try again|retry/i })).toBeNull();
      expect(await screen.findByRole("button", { name: "Send now" })).toBeInTheDocument();
    });
  });

  describe("when a page writes a draft, they open a running chat, and the first send fails", () => {
    /** @scenario A failed first send a page left leaves another open chat's running answer alone */
    it("keeps that chat's answer running with its Stop, and the team words held", async () => {
      const user = userEvent.setup();
      await openNewTeamChat();
      const fail = failNextCreate();
      await typeAndSend({ user, text: OWN });
      await waitFor(() => expect(server.log).toHaveLength(1));
      seedPageDraft(createLangyAsk());
      await typeAndSend({ user, text: "" });
      await waitFor(() => expect(useLangyStore.getState().draft).toBe(""));
      await openRunningOtherChat({ user });
      expect(useLangyStore.getState().awaitingFirstSend?.leftForPage).toBe(true);
      expect(queued()).not.toContainEqual([null, OWN]);
      expect(queued()).toContainEqual([null, expect.stringContaining("Costs doubled")]);

      await act(async () => fail());
      // Only the left send's failure puts its words in the page's queue.
      await waitFor(() => expect(queued()).toContainEqual([null, OWN]));
      expect(useLangyStore.getState().turnPhase).toBe("active");
      // The send ends on an empty stream, which useChat finishes as ready.
      act(() => engine.set("ready"));

      expect(useLangyStore.getState().turnPhase).toBe("active");
      expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
      expect(queueHeldFor(null)).toBe(true);

      // The wait ended, so nothing keeps the page's words from Send now.
      expect(useLangyStore.getState().awaitingFirstSend).toBeNull();
      // Send now lists the open chat's queue only: New chat opens the page's chat again.
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      expect(queued()).toContainEqual([null, expect.stringContaining("Costs doubled")]);
      expect(await screen.findByRole("button", { name: "Send now" })).toBeEnabled();
    });
  });

  describe("when words wait in the new chat and they open a running team chat", () => {
    /** @scenario Words waiting in a new chat stay there when another chat is opened */
    it("keeps the words held in the new chat and sends none into the team chat", async () => {
      const user = userEvent.setup();
      await sendOwnFirstMessageAndHold({ user });
      await queueBehindFirstSend({ user });
      // The fake reads history at once, as a cached chat does: it loads in the opening render.
      await openRunningOtherChat({ user, visibility: "team" });

      expect(queued()).toEqual([[null, QUEUED]]);
      expect(queueHeldFor(null)).toBe(true);

      // Opening the chat stopped this browser's stream, which useChat ends as ready.
      delete server.inFlight[OTHER_CHAT];
      act(() => engine.set("ready"));
      await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("idle"));

      expect(server.log.filter(({ conversationId }) => conversationId === OTHER_CHAT)).toEqual([]);
      expect(queued()).toEqual([[null, QUEUED]]);
      expect(queueHeldFor(null)).toBe(true);
    });
  });

  describe("when a page adds only its context, then a draft while they are typing", () => {
    /** @scenario A page's context never joins a chat whose first message is still sending */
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
    /** @scenario After a blank New chat during the first send, a page's context-only ask attaches nothing */
    it("adds none of the page to the new chat, so what they send carries none of it", async () => {
      const user = userEvent.setup();
      const release = await sendOwnFirstMessageAndHold({ user });
      await user.click(screen.getByRole("button", { name: "New chat" }));
      await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));

      act(() => createLangyAsk().ask({ context: [COSTS_CONTEXT] }));
      await landHeldIds(release);
      await typeAndSend({ user, text: TYPED });

      await waitFor(() => expect(requestsCarrying(TYPED)).toHaveLength(1));
      expect(ledger().filter((row) => row.carriesPage)).toEqual([]);
    });
  });
});
