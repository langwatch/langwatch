/**
 * A context chip belongs to the message it was sent with: the chat the person moves to next
 * shows none of it, and nothing they send there carries it.
 * @vitest-environment jsdom
 * Spec: specs/langy/langy-context-attach.feature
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
/** The send in flight, as useChat holds its signal: a stop aborts this and nothing else. */
const sendAbort = vi.hoisted(() => ({ current: null as AbortController | null }));

/** useChat's status and messages as a tiny store, so the panel sees what a send puts up. */
const engine = vi.hoisted(() => {
  let status = "ready";
  let messages: UIMessage[] = [];
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    read: () => status,
    readMessages: () => messages,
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
  };
});

vi.mock("@ai-sdk/react", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useChat: (options: { transport: ChatTransport<UIMessage> }) => {
      transportRef.current = options.transport;
      const status = useSyncExternalStore(engine.subscribe, engine.read);
      const messages = useSyncExternalStore(engine.subscribe, engine.readMessages);
      return {
        messages,
        sendMessage: chatSend.sendMessage,
        // Chat.stop: aborts only while submitted or streaming.
        stop: () => {
          if (engine.read() === "submitted" || engine.read() === "streaming") {
            sendAbort.current?.abort();
          }
        },
        status,
        setMessages: engine.setMessages,
        error: undefined,
        clearError: () => undefined,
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
type TurnInput = {
  conversationId?: string;
  pageContext?: { kind: string; ref: string; label: string }[];
  messages?: unknown[];
};

const COSTS_CONTEXT = {
  kind: "dashboard",
  ref: "board-costs",
  label: "Costs",
  key: "dashboard:board-costs",
} as const;
const QUESTION_IN_A = "why did costs double?";
const QUESTION_IN_B = "and how many refunds were triaged?";
/** Chat B: another of the person's chats, its answer long finished. */
const CHAT_B = "conv-b";
const CHAT_B_TITLE = "Refund triage";

/** The fake server: every create mints its own id; a test may hold the next one. */
const server = {
  seq: 0,
  holdNextCreate: null as Promise<void> | null,
  log: [] as { path: TurnPath; input: TurnInput; conversationId: string }[],
  history: {} as Record<string, string>,
  listed: [] as LangyConversationListItemDto[],
};

async function serve({ path, input }: { path: TurnPath; input: TurnInput }) {
  const isCreate = path === "createConversation";
  const id = isCreate ? `conv-${++server.seq}` : String(input.conversationId);
  server.log.push({ path, input, conversationId: id });
  const hold = isCreate ? server.holdNextCreate : null;
  if (isCreate) server.holdNextCreate = null;
  if (hold) await hold;
  return { conversationId: id, turnId: `turn-${++server.seq}` };
}

/** Holds the next create until the returned release runs, as a cold server does. */
function holdNextCreate(): () => void {
  let release!: () => void;
  server.holdNextCreate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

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
    } catch {
      engine.set("ready");
    }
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

/** Lists chat B in Recent chats, so the panel reads it straight away. */
function listChatB() {
  server.listed = [
    {
      id: CHAT_B,
      title: CHAT_B_TITLE,
      isShared: false,
      isOwn: true,
      origin: "interactive",
      visibility: "private",
      access: "open",
      messageCount: 2,
      lastActivityAtMs: Date.now(),
    },
  ];
  server.history[CHAT_B] = "an earlier question";
}

/** Any context control showing a chip: the composer counts what it holds. */
const heldContext = () => screen.queryByRole("button", { name: /^Context: [1-9]\d* included$/ });

beforeEach(() => {
  server.seq = 0;
  server.holdNextCreate = null;
  server.log = [];
  server.history = {};
  server.listed = [];
  transportRef.current = null;
  chatSend.sendMessage.mockReset();
  sendThroughTransport();
  engine.set("ready");
  engine.setMessages([]);
  window.localStorage.clear();
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [] });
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
    pendingPrompt: null,
    pendingPromptContinues: false,
    askOrigin: null,
    attachedContext: [],
    chosenChipIds: new Set<string>(),
    dismissedChipIds: new Set<string>(),
  });
});

afterEach(() => {
  cleanup();
});

describe("given a page's context chip is attached in chat A", () => {
  describe("when the person sends there, then opens chat B before the send settles", () => {
    /** @scenario "A context chip stays with the chat it was sent in" */
    it("sends the chip with chat A's message, and chat B shows and sends none of it", async () => {
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
      act(() => createLangyAsk().ask({ context: [COSTS_CONTEXT] }));
      expect(
        await screen.findByRole("button", { name: "Context: 1 included" }),
      ).toBeInTheDocument();

      const settleChatA = holdNextCreate();
      await typeAndSend({ user, text: QUESTION_IN_A });
      await waitFor(() => expect(requestsCarrying(QUESTION_IN_A)).toHaveLength(1));

      listChatB();
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      await user.click(await screen.findByRole("button", { name: new RegExp(`^${CHAT_B_TITLE}`) }));
      await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(CHAT_B));
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await act(async () => settleChatA());

      expect(requestsCarrying(QUESTION_IN_A)[0]!.input.pageContext).toEqual([
        expect.objectContaining({ kind: COSTS_CONTEXT.kind, ref: COSTS_CONTEXT.ref }),
      ]);
      expect(heldContext()).toBeNull();

      await typeAndSend({ user, text: QUESTION_IN_B });
      await waitFor(() => expect(requestsCarrying(QUESTION_IN_B)).toHaveLength(1));
      expect(requestsCarrying(QUESTION_IN_B)[0]).toMatchObject({
        path: "continueConversation",
        conversationId: CHAT_B,
      });
      expect(requestsCarrying(QUESTION_IN_B)[0]!.input.pageContext).toBeUndefined();
    });
  });
});

describe("given a page's context chip is attached in a chat where nothing was sent", () => {
  type Switch = {
    by: string;
    switchChat: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  };
  const switches: Switch[] = [
    {
      by: "opening chat B from Recent chats",
      switchChat: async (user) => {
        listChatB();
        await user.click(screen.getByRole("button", { name: "Recent chats" }));
        await user.click(
          await screen.findByRole("button", { name: new RegExp(`^${CHAT_B_TITLE}`) }),
        );
        await waitFor(() => expect(useLangyStore.getState().activeConversationId).toBe(CHAT_B));
      },
    },
    {
      by: "starting a new chat",
      switchChat: async (user) => {
        await user.click(screen.getByRole("button", { name: "New chat" }));
        await user.click(await screen.findByRole("menuitem", { name: /Private conversation/ }));
      },
    },
  ];

  describe.each(switches)("when the person switches chat by $by", ({ switchChat }) => {
    /** @scenario "A context chip in a chat where nothing was sent goes when the person switches chat" */
    it("shows the chip no more, and their next message there carries none of it", async () => {
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
      act(() => createLangyAsk().ask({ context: [COSTS_CONTEXT] }));
      expect(
        await screen.findByRole("button", { name: "Context: 1 included" }),
      ).toBeInTheDocument();

      await switchChat(user);

      await waitFor(() => expect(heldContext()).toBeNull());
      const { chosenChipIds, attachedContext } = useLangyStore.getState();
      expect({ chosen: [...chosenChipIds], attachedContext }).toEqual({
        chosen: [],
        attachedContext: [],
      });
      await waitFor(() => expect(engine.read()).toBe("ready"));
      await typeAndSend({ user, text: QUESTION_IN_B });
      await waitFor(() => expect(requestsCarrying(QUESTION_IN_B)).toHaveLength(1));
      expect(requestsCarrying(QUESTION_IN_B)[0]!.input.pageContext).toBeUndefined();
    });
  });
});
