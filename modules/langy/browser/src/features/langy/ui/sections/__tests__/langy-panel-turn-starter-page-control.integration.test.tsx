/**
 * A shared conversation's turn followed from a tab whose reader did not start it: the tab shows the
 * turn, but its navigation and page actions run only in the starter's own tabs.
 * @vitest-environment jsdom
 * @see specs/langy/langy-ui-actions.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ChatTransport, UIMessage } from "ai";
import { type ReactNode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

type ChatMessage = {
  id: string;
  role: string;
  parts: { type: string; text: string }[];
  metadata?: unknown;
};

const chatRef = {
  messages: [] as ChatMessage[],
  sendMessage: vi.fn(),
  stop: vi.fn(),
  status: "ready" as "ready" | "submitted" | "streaming" | "error",
  setMessages: vi.fn(),
  resumeStream: vi.fn(),
};

/** The durable transcript `langy.messages` answers, and the re-reads the panel asks for. */
const { historyRef, refetchHistoryMock } = vi.hoisted(() => ({
  historyRef: {
    current: undefined as
      | {
          messages: unknown[];
          isTurnInFlight: boolean;
          inFlightTurnId: string | null;
          currentTurnId: string | null;
        }
      | undefined,
  },
  refetchHistoryMock: vi.fn(),
}));

const transportRef = {
  current: null as ChatTransport<UIMessage> | null,
};

/** Mocks mutate in place; readers subscribe here so the compiled panel sees the change. */
const changes = vi.hoisted(() => ({ version: 0, listeners: new Set<() => void>() }));
function useChanges() {
  "use no memo";
  return useSyncExternalStore(
    (listener) => {
      changes.listeners.add(listener);
      return () => void changes.listeners.delete(listener);
    },
    () => changes.version,
  );
}

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: { transport: ChatTransport<UIMessage> }) => {
    "use no memo";
    useChanges();
    transportRef.current = options.transport;
    return {
      messages: chatRef.messages,
      sendMessage: chatRef.sendMessage,
      stop: chatRef.stop,
      status: chatRef.status,
      setMessages: chatRef.setMessages,
      error: undefined,
      clearError: vi.fn(),
      regenerate: vi.fn(),
      resumeStream: chatRef.resumeStream,
    };
  },
}));

const mutation = vi.fn();
const subscription = vi.fn((_input: unknown, _options: unknown) => ({
  unsubscribe: vi.fn(),
}));
const claimUiAction = vi.fn(async (_input: unknown) => ({ isClaimed: true }));
const completeUiAction = vi.fn(async (_input: unknown) => ({ isAccepted: true }));

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, withFallback } =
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
        onTurnStream: {
          subscribe: (input: unknown, options: unknown) => subscription(input, options),
        },
        claimUiAction: { mutate: (input: unknown) => claimUiAction(input) },
        completeUiAction: { mutate: (input: unknown) => completeUiAction(input) },
      },
    },
  });

  const explicitApi: Record<string, unknown> = {
    langy: withFallback({
      list: {
        useInfiniteQuery: () => ({
          ...idleQuery(),
          data: { pages: [{ items: [], nextCursor: null }] },
          fetchNextPage: () => Promise.resolve(),
          hasNextPage: false,
          isFetchingNextPage: false,
        }),
      },
      modelsAllowed: {
        useQuery: () => ({
          data: { modelsAllowed: null },
          isLoading: false,
          isError: false,
        }),
      },
      messages: {
        useQuery: () => {
          "use no memo";
          useChanges();
          return {
            data: historyRef.current,
            isLoading: false,
            isFetching: false,
            isError: false,
            isSuccess: !!historyRef.current,
            error: null,
            refetch: () => {
              refetchHistoryMock();
              return Promise.resolve();
            },
          };
        },
      },
      stopTurn: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
      onConversationUpdate: { useSubscription: () => undefined },
    }),
    useUtils: () => trpcUtils,
    useContext: () => trpcUtils,
    modelProvider: {
      getResolvedDefault: {
        useQuery: () => ({
          data: { model: "openai/gpt-5-mini" },
          isLoading: false,
          isSuccess: true,
          isError: false,
          refetch: () => Promise.resolve(),
        }),
      },
      listAllForProjectForFrontend: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
      setRoleAssignmentForScope: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
      setFeatureOverrideForScope: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
    },
    virtualKeys: {
      list: { useQuery: () => ({ data: undefined, isLoading: false }) },
    },
    github: {
      getConnectionStatus: {
        useQuery: () => ({ data: undefined, isLoading: false, isError: true }),
      },
      disconnect: { useMutation: () => ({ mutate: () => undefined, isPending: false }) },
    },
  };

  return {
    api: withFallback(explicitApi),
  };
});

import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { type LangyUiActionHandlers } from "../../../../../model/ui-actions/langy-ui-action-types.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import { LangySidecar } from "../langy-panel.tsx";

const PROJECT_ID = "project-demo";
const navigateMock = vi.fn();

// Page control is released; every other flag stays off.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: ({ name }: { name: string }) => ({
    enabled: name === "release_langy_ui_actions",
    isLoading: false,
  }),
}));

const STARTER_ID = "user-starter";
const TEAMMATE_ID = "user-teammate";
/** Who the tab is signed in as. */
const readerRef = { id: STARTER_ID };

class FakeLangyHost extends LangyHostApi {
  project() {
    return { id: PROJECT_ID, slug: "demo", name: "demo" };
  }
  organization() {
    return { id: "org-demo" };
  }
  team() {
    return {
      id: "team-1",
      isPersonal: false,
      members: [{ userId: STARTER_ID }, { userId: TEAMMATE_ID }],
    };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: readerRef.id, email: "staff@langwatch.ai" };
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
    return { params: {}, query: {}, pathname: "/demo/experiments" };
  }
  setQuery() {}
  navigate(to: string) {
    navigateMock(to);
  }
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}
const host = new FakeLangyHost();

const Wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">
    <UiHostServicesContextProvider value={createUiHostServicesFromHost(host)}>
      <LangyHostProvider value={host}>
        <LangyProvider>{children}</LangyProvider>
      </LangyHostProvider>
    </UiHostServicesContextProvider>
  </DesignSystemProvider>
);

const run = vi.fn(() => ({ targetId: "target-2" }));

/** A page that handles the dispatched kind, so only whose turn it is decides. */
const handlersRef = {
  current: {
    "workbench.duplicateTarget": {
      payloadSchema: z.object({ targetId: z.string() }),
      run,
    },
  } as LangyUiActionHandlers,
};

function renderPanel() {
  return render(<LangySidecar actionHandlersRef={handlersRef} />, { wrapper: Wrapper });
}

beforeEach(() => {
  chatRef.messages = [];
  chatRef.status = "ready";
  chatRef.sendMessage.mockReset();
  chatRef.setMessages.mockReset();
  chatRef.resumeStream.mockReset();
  historyRef.current = undefined;
  refetchHistoryMock.mockClear();
  transportRef.current = null;
  mutation.mockReset();
  mutation.mockResolvedValue({ conversationId: "conv-1", turnId: "turn-1" });
  subscription.mockClear();
  navigateMock.mockClear();
  claimUiAction.mockClear();
  completeUiAction.mockClear();
  run.mockClear();
  readerRef.id = STARTER_ID;
  window.localStorage.clear();
  useLangyStore.setState({
    isOpen: true,
    activeConversationId: null,
    historyLoadConversationId: null,
  });
});

afterEach(() => {
  cleanup();
});

/** The `onData` handler the transport most recently handed a subscription. */
function latestOnData(): (entry: unknown) => void {
  const call = subscription.mock.calls.at(-1)!;
  const opts = call[1] as { onData: (entry: unknown) => void };
  return opts.onData;
}

const NAVIGATE_ENTRY = { type: "navigate", href: "/demo/simulations/set_1/batch_1?openRun=run_1" };
const UI_ENTRY = {
  type: "ui",
  actionId: "action-1",
  kind: "workbench.duplicateTarget",
  payload: { targetId: "target-1" },
};

/** The turn's opening message as the record reads it back: in a team chat it names its author. */
function openingMessageBy(userId: string): ChatMessage {
  return {
    id: "message-1",
    role: "user",
    parts: [{ type: "text", text: "duplicate that column" }],
    metadata: { recorded: true, author: { userId, name: null, image: null } },
  };
}

/** Open the conversation, adopt its running turn from the record, and reattach to its stream. */
async function followAdoptedTurn() {
  renderPanel();
  await waitFor(() => expect(transportRef.current).not.toBeNull());
  act(() => {
    useLangyStore.setState({ activeConversationId: "conv-1" });
  });
  act(() => {
    useLangyStore.getState().seedTurnProjection({
      cursor: { acceptedAt: 1, eventId: "event-1" },
      currentTurnId: "turn-9",
    });
  });
  await waitFor(() => expect(chatRef.resumeStream).toHaveBeenCalledTimes(1));
  await act(async () => {
    await transportRef.current!.reconnectToStream({ chatId: "chat-1" });
  });
  expect(subscription).toHaveBeenCalledTimes(1);
}

/** Let anything an entry would have started settle. */
async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("Rule: a turn's page actions and navigation stay with the person who started it", () => {
  beforeEach(() => {
    // A tab that tracks a turn does not adopt another; each case starts from a fresh store.
    useLangyStore.setState(useLangyStore.getInitialState(), true);
    useLangyStore.setState({ isOpen: true });
  });

  describe("given a teammate's tab follows a turn another member started", () => {
    /** @scenario A tab following another person's turn does not act on the page */
    it("shows the turn but neither navigates nor claims its page action", async () => {
      readerRef.id = TEAMMATE_ID;
      chatRef.messages = [openingMessageBy(STARTER_ID)];
      await followAdoptedTurn();

      act(() => {
        latestOnData()(NAVIGATE_ENTRY);
        latestOnData()(UI_ENTRY);
      });
      await settle();

      expect(navigateMock).not.toHaveBeenCalled();
      expect(claimUiAction).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe("given the followed turn settles and the tab adopts the next running turn", () => {
    /** @scenario A late instruction from another person's settled turn does not act on the page */
    it("ignores the navigation and page action its stream still delivers", async () => {
      readerRef.id = TEAMMATE_ID;
      chatRef.messages = [openingMessageBy(STARTER_ID)];
      await followAdoptedTurn();
      const fromFollowedTurn = latestOnData();
      // The followed turn's stream is still open, so the engine does not resume the next turn.
      chatRef.status = "streaming";
      act(() => {
        useLangyStore.getState().settleTurn("turn-9");
        useLangyStore.getState().seedTurnProjection({
          cursor: { acceptedAt: 2, eventId: "event-2" },
          currentTurnId: "turn-10",
        });
      });
      expect(useLangyStore.getState().activeTurnId).toBe("turn-10");
      expect(chatRef.resumeStream).toHaveBeenCalledTimes(1);

      act(() => {
        fromFollowedTurn(NAVIGATE_ENTRY);
        fromFollowedTurn(UI_ENTRY);
      });
      await settle();

      expect(navigateMock).not.toHaveBeenCalled();
      expect(claimUiAction).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe("given the starter's own tab adopts the turn after a reload or in a second tab", () => {
    /** @scenario The turn's own user still acts on the page from any of their tabs */
    it("navigates and claims the page action", async () => {
      chatRef.messages = [openingMessageBy(STARTER_ID)];
      await followAdoptedTurn();

      act(() => {
        latestOnData()(NAVIGATE_ENTRY);
        latestOnData()(UI_ENTRY);
      });

      expect(navigateMock).toHaveBeenCalledWith(NAVIGATE_ENTRY.href);
      await waitFor(() => expect(claimUiAction).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    });
  });
});
