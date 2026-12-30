/**
 * Agent-driven page control, at the panel: a `ui` entry on the live turn stream reaches the
 * page's own handler through a claim, and the rollout flag is what closes that channel.
 * @vitest-environment jsdom
 * @see specs/langy/langy-ui-actions.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ChatTransport, UIMessage } from "ai";
import { type ReactNode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import { type LangyUiActionHandlers } from "../../../../../model/ui-actions/langy-ui-action-types.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";

// The auto-resizing textarea (Ark's field-textarea) reaches for
// ResizeObserver on mount, which jsdom does not implement.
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

const chatRef = {
  messages: [] as {
    id: string;
    role: string;
    parts: { type: string; text: string }[];
  }[],
  sendMessage: vi.fn(),
  stop: vi.fn(),
  status: "ready" as "ready" | "submitted" | "streaming" | "error",
  setMessages: vi.fn(),
};

const transportRef = {
  current: null as ChatTransport<UIMessage> | null,
};

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: { transport: ChatTransport<UIMessage> }) => {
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
    };
  },
}));

const mutation = vi.fn();
const claimUiAction = vi.fn(async (_input: unknown) => ({ isClaimed: true }));
const completeUiAction = vi.fn(async (_input: unknown) => ({
  isAccepted: true,
}));
const subscription = vi.fn((_input: unknown, _options: unknown) => ({
  unsubscribe: vi.fn(),
}));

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
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          isFetching: false,
          isError: false,
        }),
      },
      warmWorker: {
        useMutation: () => ({ mutate: () => undefined }),
      },
      // ADR-129: the panel reads the shared folder and answers a question card's wait;
      // neither is what these tests drive.
      getLocalWorkspace: {
        useQuery: () => ({ data: undefined, refetch: () => undefined }),
      },
      localRecord: {
        useQuery: () => ({ data: undefined, refetch: () => undefined }),
      },
      answerQuestion: {
        useMutation: () => ({ mutate: () => undefined, isPending: false }),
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

import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { LangySidecar } from "../langy-panel.tsx";

const PROJECT_ID = "project-demo";

// The panel reads two flags: the peek dock and the UI-action channel. This
// double answers per key so a test can close the channel and leave the rest of
// the panel as it was.
const flagsRef = {
  current: { release_langy_ui_actions: true } as Record<string, boolean>,
  version: 0,
  listeners: new Set<() => void>(),
};

function setFlags(flags: Record<string, boolean>) {
  flagsRef.current = flags;
  flagsRef.version += 1;
  flagsRef.listeners.forEach((listener) => listener());
}

// Subscribes, so a flag flipped mid-turn reaches the compiled panel.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: ({ name: flag }: { name: string }) => {
    "use no memo";
    useSyncExternalStore(
      (listener) => {
        flagsRef.listeners.add(listener);
        return () => void flagsRef.listeners.delete(listener);
      },
      () => flagsRef.version,
    );
    return { enabled: flagsRef.current[flag] ?? false, isLoading: false };
  },
}));

class FakeLangyHost extends LangyHostApi {
  project() {
    return { id: PROJECT_ID, slug: "demo", name: "demo" };
  }
  organization() {
    return { id: "org-demo" };
  }
  team() {
    return { id: "team-1", isPersonal: false, members: [{ userId: "user-1" }] };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: "user-1", email: "staff@langwatch.ai" };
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
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}
const host = new FakeLangyHost();

const Wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">
    <LangyHostProvider value={host}>
      <LangyProvider>{children}</LangyProvider>
    </LangyHostProvider>
  </DesignSystemProvider>
);

const run = vi.fn(() => ({ targetId: "target-2" }));

/** A page that handles the dispatched kind, so only the flag can stop it. */
const handlersRef = {
  current: {
    "workbench.duplicateTarget": {
      payloadSchema: z.object({ targetId: z.string() }),
      run,
    },
  } as LangyUiActionHandlers,
};

function renderPanel() {
  return render(<LangySidecar actionHandlersRef={handlersRef} />, {
    wrapper: Wrapper,
  });
}

const sendOptions: Parameters<ChatTransport<UIMessage>["sendMessages"]>[0] = {
  trigger: "submit-message",
  chatId: "chat-1",
  messageId: undefined,
  abortSignal: undefined,
  messages: [
    {
      id: "message-1",
      role: "user",
      parts: [{ type: "text", text: "duplicate that column" }],
    },
  ],
};

const UI_ENTRY = {
  type: "ui",
  actionId: "action-1",
  kind: "workbench.duplicateTarget",
  payload: { targetId: "target-1" },
};

beforeEach(() => {
  setFlags({ release_langy_ui_actions: true });
  chatRef.messages = [];
  chatRef.status = "ready";
  chatRef.sendMessage.mockReset();
  chatRef.setMessages.mockReset();
  transportRef.current = null;
  mutation.mockReset();
  mutation.mockResolvedValue({ conversationId: "conv-1", turnId: "turn-1" });
  subscription.mockClear();
  claimUiAction.mockClear();
  completeUiAction.mockClear();
  run.mockClear();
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

/** Mount the panel and start a turn, so the live stream is open. */
async function startTurn() {
  const rendered = renderPanel();
  await waitFor(() => expect(transportRef.current).not.toBeNull());
  await act(async () => {
    await transportRef.current!.sendMessages(sendOptions);
  });
  await waitFor(() => expect(subscription).toHaveBeenCalledTimes(1));
  return rendered;
}

describe("Feature: Langy drives the open page through typed UI actions", () => {
  describe("when the page executes the action the agent dispatched", () => {
    describe("given the page handles the dispatched kind", () => {
      describe("when the action arrives on the turn's stream", () => {
        it("claims the action and runs the page's handler", async () => {
          await startTurn();

          act(() => {
            latestOnData()(UI_ENTRY);
          });

          await waitFor(() => expect(claimUiAction).toHaveBeenCalledTimes(1));
          // The turn is not part of the claim: the page and the dispatch read
          // the conversation's current turn from records that settle at
          // different moments, and a claim refused on that difference sent
          // live work to the backend with the page open.
          expect(claimUiAction).toHaveBeenCalledWith({
            projectId: "project-demo",
            conversationId: "conv-1",
            actionId: "action-1",
            attemptId: expect.any(String),
          });
          await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
        });
      });
    });
  });

  describe("given page control is switched off by its rollout flag", () => {
    describe("given page control was switched off before the action arrived", () => {
      describe("when the action arrives on the turn's stream", () => {
        /** @scenario "With page control rolled back, the open page ignores dispatched actions" */
        it("never claims the action, and the page's handler never runs", async () => {
          await startTurn();

          // The flag flips mid-turn: the panel is already mounted and the
          // transport is memoised, so this is the case the ref exists for.
          act(() => setFlags({ release_langy_ui_actions: false }));

          act(() => {
            latestOnData()(UI_ENTRY);
          });
          // Let anything the dispatch would have started settle first.
          await act(async () => {
            await Promise.resolve();
          });

          expect(claimUiAction).not.toHaveBeenCalled();
          expect(completeUiAction).not.toHaveBeenCalled();
          expect(run).not.toHaveBeenCalled();
        });
      });
    });
  });
});
