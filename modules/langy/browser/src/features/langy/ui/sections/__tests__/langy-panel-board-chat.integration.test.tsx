/**
 * A new board starts a new Langy chat about it, keeping the chat that was open in the history;
 * what the page shows changes only the context chip, never the chat.
 * @vitest-environment jsdom
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "project-demo";

const sendMessage = vi.hoisted(() => vi.fn());

// A loaded project with no traces yet, so the empty panel offers its first suggestions.
vi.mock("../../../../../behavior/home/use-project-reach.ts", () => ({
  useProjectReach: () => ({
    isLoading: false,
    hasTraces: false,
    hasEvaluations: false,
    hasExperiments: false,
  }),
}));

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

vi.mock("@ai-sdk/react", () => ({
  useChat: () => ({
    messages: [],
    sendMessage,
    stop: vi.fn(),
    status: "ready",
    setMessages: vi.fn(),
    error: undefined,
    clearError: vi.fn(),
    regenerate: vi.fn(),
  }),
}));

const currentDrawerRef = { current: undefined as string | undefined };
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    currentDrawer: currentDrawerRef.current,
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    goBack: vi.fn(),
  }),
}));

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

const ONE_CONVERSATION = {
  id: "conv-1",
  title: "Debugging the trace pipeline",
  isShared: false,
  isOwn: true,
  messageCount: 3,
  lastActivityAtMs: Date.now(),
};

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, withFallback } =
    await import("../../../__tests__/support/langy-api-mock.ts");

  const trpcUtils = createTrpcUtils();

  const explicitApi: Record<string, unknown> = {
    langy: withFallback({
      list: {
        useInfiniteQuery: () => ({
          ...idleQuery(),
          data: { pages: [{ items: [ONE_CONVERSATION], nextCursor: null }] },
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

  return { api: withFallback(explicitApi) };
});

import { createLangyAsk } from "../../../../../behavior/langy-ask.capability.ts";
import { useLangyPageContextStore } from "../../../../../behavior/langy-page-context.store.ts";
import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import {
  RecordingAnalyticsProvider,
  RecordingUiAnalytics,
} from "../../../__tests__/recording-analytics.test-helpers.tsx";
import { LangySidecar } from "../langy-panel.tsx";

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

class FakeLangyHost extends LangyHostApi {
  project() {
    return { id: PROJECT_ID, slug: "demo", name: "demo" };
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
    <RecordingAnalyticsProvider analytics={new RecordingUiAnalytics()}>
      <LangyHostProvider value={new FakeLangyHost()}>
        <LangyProvider>{children}</LangyProvider>
      </LangyHostProvider>
    </RecordingAnalyticsProvider>
  </DesignSystemProvider>
);

const WEEKLY_COSTS = {
  title: "Weekly costs",
  intro: "I read this board, its data and its period.",
  topic: "About this board",
  questions: ["Where does my money go?", "What changed this week?"],
};

beforeEach(() => {
  sendMessage.mockReset();
  currentDrawerRef.current = undefined;
  useLangyStore.setState({
    isOpen: true,
    activeConversationId: ONE_CONVERSATION.id,
    // The panel already announced this project, so its chat stays open as it mounts.
    activeConversationScope: { userId: null, organizationId: null, projectId: PROJECT_ID },
    scopeAnnounced: true,
    draft: "",
  });
});

afterEach(() => cleanup());

describe("a new board's Langy chat", () => {
  describe("given the panel is open on a chat about another board", () => {
    /** @scenario "Creating a board starts a new Langy chat about it" */
    it("starts a new chat titled with the board, about its data, offering the earlier chat", async () => {
      render(<LangySidecar />, { wrapper: Wrapper });

      act(() => createLangyAsk().startChat(WEEKLY_COSTS));

      const opener = await screen.findByTestId("langy-empty-state");
      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(screen.getByTitle("Weekly costs")).toBeInTheDocument();
      expect(within(opener).getByText("New chat: Weekly costs")).toBeInTheDocument();
      expect(within(opener).getByText(WEEKLY_COSTS.intro)).toBeInTheDocument();
      expect(within(opener).getByText("About this board")).toBeInTheDocument();
      for (const question of WEEKLY_COSTS.questions) {
        expect(within(opener).getByRole("button", { name: question })).toBeInTheDocument();
      }
      expect(
        within(opener).getByRole("button", {
          name: `Earlier chat: ${ONE_CONVERSATION.title}`,
        }),
      ).toBeInTheDocument();
    });

    /** @scenario "Creating a board starts a new Langy chat about it" */
    it("asks a suggested question about the board when it is picked", async () => {
      const user = userEvent.setup();
      render(<LangySidecar />, { wrapper: Wrapper });
      act(() => createLangyAsk().startChat(WEEKLY_COSTS));

      const opener = await screen.findByTestId("langy-empty-state");
      await user.click(within(opener).getByRole("button", { name: "Where does my money go?" }));

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    });

    /** @scenario "Creating a board starts a new Langy chat about it" */
    it("keeps the earlier chat: the history lists it and its link opens it again", async () => {
      const user = userEvent.setup();
      render(<LangySidecar />, { wrapper: Wrapper });
      act(() => createLangyAsk().startChat(WEEKLY_COSTS));

      const opener = await screen.findByTestId("langy-empty-state");
      await user.click(screen.getByRole("button", { name: "Recent chats" }));
      expect(await screen.findByText(ONE_CONVERSATION.title)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Recent chats" }));

      await user.click(
        within(await screen.findByTestId("langy-empty-state")).getByRole("button", {
          name: `Earlier chat: ${ONE_CONVERSATION.title}`,
        }),
      );

      expect(opener).not.toBeInTheDocument();
      expect(useLangyStore.getState().activeConversationId).toBe(ONE_CONVERSATION.id);
    });
  });

  describe("given the panel is closed", () => {
    /** @scenario "Creating a board starts a new Langy chat about it" */
    it("opens the panel on the new chat, keeping the earlier one to offer back", async () => {
      // From the store's initial state: the shared beforeEach patches only a few fields, so a
      // chatStart, history load or kept link preference from an earlier test would leak in.
      useLangyStore.setState(useLangyStore.getInitialState(), true);
      useLangyStore.setState({
        isOpen: false,
        activeConversationId: ONE_CONVERSATION.id,
        activeConversationScope: { userId: null, organizationId: null, projectId: PROJECT_ID },
        scopeAnnounced: true,
      });
      render(<LangySidecar />, { wrapper: Wrapper });

      act(() => createLangyAsk().startChat(WEEKLY_COSTS));

      expect(useLangyStore.getState().isOpen).toBe(true);
      const opener = await screen.findByTestId("langy-empty-state");
      expect(within(opener).getByText("New chat: Weekly costs")).toBeInTheDocument();
      expect(
        await within(opener).findByRole("button", {
          name: `Earlier chat: ${ONE_CONVERSATION.title}`,
        }),
      ).toBeInTheDocument();
    });
  });

  describe("given the panel is open on a chat", () => {
    /** @scenario "Opening a board I already have keeps the chat I have open" */
    it("keeps that chat when a stored board comes on screen and hands over its chip", () => {
      const ask = createLangyAsk();
      const chip = {
        id: "dashboard:board-stored",
        kind: "dashboard" as const,
        label: "dashboard: Agent health · 7d · 1d",
        ref: "dashboard Agent health",
      };

      act(() => {
        ask.onScreen({ ref: "board-stored" });
        useLangyPageContextStore.getState().register([chip]);
      });

      expect(useLangyStore.getState().activeConversationId).toBe(ONE_CONVERSATION.id);
      expect(useLangyPageContextStore.getState().pageContext).toEqual([chip]);
    });
  });
});
