/**
 * New chat in the panel: where team conversations are on offer it asks team or private, team
 * first and the default, and the first send of the new chat asks for the kind picked. Anywhere
 * else New chat starts a private chat at once.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature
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

const transportRef = { current: null as ChatTransport<UIMessage> | null };

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: { transport: ChatTransport<UIMessage> }) => {
    transportRef.current = options.transport;
    return {
      messages: [],
      sendMessage: vi.fn(),
      stop: vi.fn(),
      status: "ready",
      setMessages: vi.fn(),
      error: undefined,
      clearError: vi.fn(),
      regenerate: vi.fn(),
      resumeStream: vi.fn(),
    };
  },
}));

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

/** What `langy.teamAccess` answers; each test says whether team is on offer. */
const teamAccessRef = {
  current: { canTeam: false, members: [] as { userId: string; name: string; image: null }[] },
};

const mutation = vi.fn();

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, withFallback, modelProviderRouter } =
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
            data: { pages: [{ items: [], nextCursor: null }] },
            fetchNextPage: () => Promise.resolve(),
            hasNextPage: false,
            isFetchingNextPage: false,
          }),
        },
        modelsAllowed: {
          useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
        },
        teamAccess: {
          useQuery: () => ({ data: teamAccessRef.current, isSuccess: true, isError: false }),
        },
        stopTurn: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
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

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import { LangySidecar } from "../langy-panel.tsx";

class FakeLangyHost extends LangyHostApi {
  project() {
    return { id: "project-demo", slug: "demo", name: "demo" };
  }
  organization() {
    return { id: "org-1" };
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
    return { params: {}, query: {}, pathname: "/demo/traces" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}

const Wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">
    <LangyHostProvider value={new FakeLangyHost()}>
      <LangyProvider>{children}</LangyProvider>
    </LangyHostProvider>
  </DesignSystemProvider>
);

function renderPanel() {
  return render(<LangySidecar />, { wrapper: Wrapper });
}

/** The first send of the open chat, through the panel's own transport. */
async function sendFirstMessage() {
  await waitFor(() => expect(transportRef.current).not.toBeNull());
  await act(async () => {
    await transportRef.current!.sendMessages({
      trigger: "submit-message",
      chatId: "chat-1",
      messageId: undefined,
      abortSignal: undefined,
      messages: [{ id: "message-1", role: "user", parts: [{ type: "text", text: "hello" }] }],
    });
  });
}

function createInput(): Record<string, unknown> {
  const call = mutation.mock.calls.find(([path]) => path === "langy.createConversation");
  expect(call).toBeDefined();
  return call![1] as Record<string, unknown>;
}

async function pickFromNewChat(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(await screen.findByRole("button", { name: "New chat" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

const TEAM_ITEM = /New team conversation/;
const PRIVATE_ITEM = /Private conversation/;
const TEAM_MARKER = { name: /^Team/ };

beforeEach(() => {
  teamAccessRef.current = { canTeam: false, members: [] };
  transportRef.current = null;
  mutation.mockReset();
  mutation.mockResolvedValue({ conversationId: "conv-new", turnId: "turn-1" });
  window.localStorage.clear();
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    activeConversationId: null,
    historyLoadConversationId: null,
    turnPhase: "idle",
  });
  useLangyStore.getState().startNewConversation();
});

afterEach(() => {
  cleanup();
});

describe("given team conversations are on offer in the project", () => {
  beforeEach(() => {
    teamAccessRef.current = {
      canTeam: true,
      members: [{ userId: "user-1", name: "Ana", image: null }],
    };
  });

  describe("when the member chooses New chat", () => {
    /** @scenario "New chat asks what kind of conversation to start" */
    it("offers a team conversation first, highlighted as the default, then a private one", async () => {
      const user = userEvent.setup();
      renderPanel();

      await user.click(await screen.findByRole("button", { name: "New chat" }));

      const items = await screen.findAllByRole("menuitem");
      expect(items).toHaveLength(2);
      expect(items[0]).toHaveAccessibleName(
        /New team conversation\s*Shared between the team and Langy\./,
      );
      expect(items[1]).toHaveAccessibleName(/Private conversation\s*Just you and Langy\./);
      await waitFor(() => expect(items[0]).toHaveAttribute("data-highlighted"));
      expect(items[1]).not.toHaveAttribute("data-highlighted");
    });
  });

  describe("when the member picks the team conversation", () => {
    it("opens an empty chat marked Team whose first send asks for a team conversation", async () => {
      const user = userEvent.setup();
      renderPanel();
      // A private pick first, so the team pick is seen to replace it.
      await pickFromNewChat(user, PRIVATE_ITEM);
      act(() => useLangyStore.getState().setDraft("half typed"));

      await pickFromNewChat(user, TEAM_ITEM);

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draft).toBe("");
      expect(await screen.findByRole("button", TEAM_MARKER)).toBeInTheDocument();
      await sendFirstMessage();
      expect(createInput()).toMatchObject({ visibility: "team" });
    });
  });

  describe("when the member picks the private conversation", () => {
    it("opens without the Team marker and its first send asks for a private conversation", async () => {
      const user = userEvent.setup();
      renderPanel();

      await pickFromNewChat(user, PRIVATE_ITEM);

      await waitFor(() => expect(screen.queryByRole("button", TEAM_MARKER)).toBeNull());
      await sendFirstMessage();
      expect(createInput()).toMatchObject({ visibility: "private" });
    });
  });

  describe("when a new chat starts without the menu, as deleting the open chat does", () => {
    it("takes the team default and forgets an earlier private pick", async () => {
      const user = userEvent.setup();
      renderPanel();
      await pickFromNewChat(user, PRIVATE_ITEM);

      act(() => useLangyStore.getState().startNewConversation());

      await sendFirstMessage();
      expect(createInput()).toMatchObject({ visibility: "team" });
    });
  });
});

describe("given team conversations are not on offer, as in a personal project", () => {
  /** @scenario "New chat in a personal project starts a private conversation straight away" */
  it("starts a private chat at once, with no menu", async () => {
    const user = userEvent.setup();
    renderPanel();
    act(() => useLangyStore.getState().setDraft("half typed"));

    await user.click(await screen.findByRole("button", { name: "New chat" }));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(useLangyStore.getState().draft).toBe("");
    expect(screen.queryByRole("button", TEAM_MARKER)).toBeNull();
    await sendFirstMessage();
    expect(createInput()).toMatchObject({ visibility: "private" });
  });
});
