/**
 * Queued words are never lost unseen, nor shown to another person or organisation.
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

/** Team is on offer; a test may give the project a latest team conversation to open on. */
const TEAM_ACCESS = vi.hoisted(() => ({
  data: {
    canTeam: true,
    members: [{ userId: "user-1", name: "Ana Lima", image: null }],
    membersTruncated: false,
    latestTeamConversationId: null as string | null,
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
import { useLangyMessageQueue } from "../../../../composer/behavior/langy-message-queue.store.ts";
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
const QUEUED = "and the agents in the support project too";
const FIRST_IN_CHAT = "how many refunds were triaged?";
const PAGE_QUESTION = "Why did costs double?";
const KICKOFF_BRIEF = "Guided onboarding kickoff. Path: llmops";
const ASKED_FROM = "dashboard:board-costs";
const OTHER_CHAT = "conv-other";
const OTHER_CHAT_TITLE = "Refund triage";
const BILLING_TEAM_CHAT = "conv-billing-team";
const SUPPORT_SCOPE = { userId: "user-1", organizationId: "org-1", projectId: "project-support" };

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

/** A new team chat whose first message, the person's own, is sent and waits for its id. */
async function sendOwnFirstMessageAndHold({ user }: { user: User }) {
  await renderPanel();
  const teamSend = holdNext({ path: "createConversation" });
  await typeAndSend({ user, text: OWN });
  await waitFor(() => expect(requestsCarrying(OWN)).toHaveLength(1));
  return teamSend;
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
  TEAM_ACCESS.data.latestTeamConversationId = null;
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
    scopeAnnounced: false,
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

/** A message queued in a running conversation of the support project. */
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

/** The panel moves to the billing project of the same person and organisation. */
async function moveToBillingProject({ rerender }: { rerender: (ui: ReactNode) => void }) {
  hostProject.current = { id: "project-billing", slug: "billing", name: "billing" };
  rerender(<LangySidecar />);
  await waitFor(() =>
    expect(useLangyStore.getState().activeConversationScope?.projectId).toBe("project-billing"),
  );
}

/** The queued message shows once where the person is, as not sent, with Copy, and never went. */
async function expectQueuedShownOnceAsNotSent() {
  await waitFor(() => expect(unsent()).toEqual([QUEUED]));
  expect(screen.getAllByText(QUEUED)).toHaveLength(1);
  expect(screen.getByText(/This wasn't sent/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeInTheDocument();
  expect(queued()).toEqual([]);
  expect(requestsCarrying(QUEUED)).toEqual([]);
}

/** Every promise already settled has run its handlers. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("given a message is queued while Langy works in a conversation of one project", () => {
  describe("when the panel moves to a project whose latest team chat Langy would open", () => {
    /** @scenario "Not-sent words survive a project move to a project with a team chat" */
    it("stays on the new chat and shows the message once as not sent, with Copy", async () => {
      // review 6508026189, project-move-words-dropped-by-opening-rule
      const user = userEvent.setup();
      const { rerender } = await queueInRunningChat({ user });
      TEAM_ACCESS.data.latestTeamConversationId = BILLING_TEAM_CHAT;

      await moveToBillingProject({ rerender });
      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));

      expect(unsent()).toEqual([QUEUED]);
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      await expectQueuedShownOnceAsNotSent();
    });
  });

  describe("when they close the panel, it moves project, and the command bar asks", () => {
    /** @scenario "Words that turn not sent while the panel is closed show once it opens" */
    it("shows the message once as not sent in the chat the question opens, with Copy", async () => {
      // review 6508026189, closed-panel-counts-as-shown (the not-sent notice)
      const user = userEvent.setup();
      const { rerender } = await queueInRunningChat({ user });
      act(() => useLangyStore.getState().closePanel());

      await moveToBillingProject({ rerender });
      expect(unsent()).toEqual([QUEUED]);
      holdNext({ path: "createConversation" });
      act(() => createLangyAsk().ask({ question: PAGE_QUESTION, askedFrom: ASKED_FROM }));
      expect(useLangyStore.getState().isOpen).toBe(true);

      await expectQueuedShownOnceAsNotSent();
    });
  });

  describe("when they close the panel, the turn ends held, and the panel moves", () => {
    /** @scenario "A held queue never seen with the panel closed shows after a project move" */
    it("shows the held message once as not sent when the panel opens, with Copy", async () => {
      // review 6508026189, closed-panel-counts-as-shown (the held queue)
      const user = userEvent.setup();
      const { rerender } = await queueInRunningChat({ user });
      act(() => useLangyStore.getState().closePanel());
      // As a failed or stopped turn does: what was queued behind it waits for Send now.
      act(() => useLangyMessageQueue.getState().hold(OTHER_CHAT));
      delete server.inFlight[OTHER_CHAT];
      await finishTurn();
      await waitFor(() => expect(useLangyStore.getState().turnPhase).toBe("idle"));

      await moveToBillingProject({ rerender });
      act(() => useLangyStore.getState().openPanel());

      await expectQueuedShownOnceAsNotSent();
    });
  });
});

describe("given Langy is answering in the conversation that is open", () => {
  describe("when a guided kickoff is queued for that same conversation", () => {
    /** @scenario "A guided kickoff for the open conversation waits for its answer to end" */
    it("keeps the answer running and sends the kickoff there only once it ends", async () => {
      // review 6508026189, kickoff-in-open-chat-cuts-its-answer
      const user = userEvent.setup();
      await renderPanel();
      server.listed = [listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: false })];
      await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
      await user.clear(await screen.findByRole("textbox"));
      await typeAndSend({ user, text: FIRST_IN_CHAT });
      await waitFor(() => expect(engine.read()).toBe("streaming"));
      const stopsBefore = chatStop.mock.calls.length;

      act(() =>
        useLangyStore
          .getState()
          .queueGuidedKickoff({ brief: KICKOFF_BRIEF, conversationId: OTHER_CHAT }),
      );
      await settle();

      expect(chatStop.mock.calls.length).toBe(stopsBefore);
      expect(engine.read()).toBe("streaming");
      expect(requestsCarrying(KICKOFF_BRIEF)).toEqual([]);
      expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT);

      await finishTurn();
      await waitFor(() => expect(requestsCarrying(KICKOFF_BRIEF)).toHaveLength(1));
      expect(requestsCarrying(KICKOFF_BRIEF)[0]).toMatchObject({
        path: "continueConversation",
        conversationId: OTHER_CHAT,
      });
    });
  });
});

describe("given a new chat's first message waits for its id", () => {
  async function refuseAfterMove({ scope }: { scope: typeof SUPPORT_SCOPE }) {
    const user = userEvent.setup();
    useLangyStore.setState({ activeConversationScope: SUPPORT_SCOPE });
    const teamSend = await sendOwnFirstMessageAndHold({ user });

    act(() => useLangyStore.getState().resetForScope(scope));
    await act(async () => teamSend.fail());
    await settle();
  }

  describe.each<{ move: string; scope: typeof SUPPORT_SCOPE }>([
    {
      move: "another organisation",
      scope: { userId: "user-1", organizationId: "org-2", projectId: "project-elsewhere" },
    },
    {
      move: "another person",
      scope: { userId: "user-2", organizationId: "org-1", projectId: "project-support" },
    },
  ])("when the panel moves to $move and then the server refuses it", ({ scope }) => {
    /** @scenario "A first message refused after a person or organisation switch shows nowhere" */
    it("never shows its words as not sent", async () => {
      // review 6508026189, late-failure-shows-words-after-organisation-switch
      await refuseAfterMove({ scope });

      expect(unsent()).toEqual([]);
      expect(screen.queryByText(/wasn't sent|weren't sent/)).not.toBeInTheDocument();
    });
  });

  describe("when the panel moves to another project of the same organisation and then the server refuses it", () => {
    /** @scenario "A first message refused after a person or organisation switch shows nowhere" */
    it("shows its words as not sent", async () => {
      // review 6508026189, late-failure-shows-words-after-organisation-switch
      await refuseAfterMove({ scope: { ...SUPPORT_SCOPE, projectId: "project-billing" } });

      await waitFor(() => expect(unsent()).toEqual([OWN]));
    });
  });
});

describe("given a follow-up sent in a chat already open waits for its ids", () => {
  describe.each<{ move: string; scope: typeof SUPPORT_SCOPE }>([
    {
      move: "another organisation",
      scope: { userId: "user-1", organizationId: "org-2", projectId: "project-elsewhere" },
    },
    {
      move: "another person",
      scope: { userId: "user-2", organizationId: "org-1", projectId: "project-support" },
    },
  ])(
    "when the panel moves to $move, the server refuses it, and the panel moves project",
    ({ scope }) => {
      /** @scenario "A follow-up refused after a person or organisation switch shows nowhere" */
      it("never shows its words as not sent, nor keeps them queued", async () => {
        // review P2 on use-langy-panel-transport.ts, follow-up words held under the old scope
        const user = userEvent.setup();
        useLangyStore.setState({ activeConversationScope: SUPPORT_SCOPE });
        const before = await renderPanel();
        server.listed = [listChat({ id: OTHER_CHAT, title: OTHER_CHAT_TITLE, running: false })];
        await pickFromRecentChats({ user, title: OTHER_CHAT_TITLE });
        await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(OTHER_CHAT));
        const followUp = holdNext({ path: "continueConversation" });
        await user.clear(await screen.findByRole("textbox"));
        await typeAndSend({ user, text: QUEUED });
        await waitFor(() => expect(requestsCarrying(QUEUED)).toHaveLength(1));

        // As the project layout does: a new project key unmounts the panel, so nothing stops the
        // send, and the scope moves. The panel mounted there has its own, idle, chat engine.
        before.unmount();
        hostProject.current = { id: scope.projectId, slug: "elsewhere", name: "elsewhere" };
        act(() => useLangyStore.getState().resetForScope(scope));
        await act(async () => followUp.fail());
        await settle();
        act(() => {
          engine.set("ready");
          engine.setMessages([]);
          engine.setError(undefined);
        });
        const { rerender } = await renderPanel();
        await moveToBillingProject({ rerender });
        await settle();

        expect(unsent()).toEqual([]);
        expect(queued()).toEqual([]);
        expect(screen.queryByText(/wasn't sent|weren't sent/)).not.toBeInTheDocument();
      });
    },
  );
});
