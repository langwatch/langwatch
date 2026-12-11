/**
 * Team Langy opens on the latest team conversation, wears the Team marker and lists who is in it.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "project-demo";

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
    sendMessage: vi.fn(),
    stop: vi.fn(),
    status: "ready",
    setMessages: vi.fn(),
    error: undefined,
    clearError: vi.fn(),
    regenerate: vi.fn(),
  }),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    currentDrawer: undefined,
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    goBack: vi.fn(),
  }),
}));

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

interface ListRow {
  id: string;
  title: string;
  visibility: "team" | "private";
  access: "open" | "closed";
  isShared: boolean;
  isOwn: boolean;
  messageCount: number;
  lastActivityAtMs: number;
}

const row = (
  id: string,
  visibility: ListRow["visibility"],
  lastActivityAtMs: number,
  access: ListRow["access"] = "open",
): ListRow => ({
  id,
  title: `Chat ${id}`,
  visibility,
  access,
  isShared: false,
  isOwn: true,
  messageCount: 2,
  lastActivityAtMs,
});

const TEAM = [
  { userId: "user-1", name: "Ana Lima", image: null },
  { userId: "user-2", name: "Ben", image: null },
  { userId: "user-3", name: "Carla", image: null },
  { userId: "user-4", name: "Dan", image: null },
];

interface Reads {
  conversations: ListRow[];
  teamAccess: { canTeam: boolean; members: typeof TEAM } | "unanswered";
  /** This project's list has answered, or another project's rows still stand in for it. */
  list: "settled" | "placeholder";
  placeholderConversations?: ListRow[];
}

/**
 * What the two reads behind the opening rule answer; each test sets its own, and `update` lets
 * an answer arrive while the panel is open.
 */
const fixture: {
  current: Reads;
  listeners: Set<() => void>;
  read: () => Reads;
  subscribe: (listener: () => void) => () => void;
  update: (patch: Partial<Reads>) => void;
} = {
  current: { conversations: [], teamAccess: "unanswered", list: "settled" },
  listeners: new Set<() => void>(),
  read: () => fixture.current,
  subscribe: (listener: () => void) => {
    fixture.listeners.add(listener);
    return () => {
      fixture.listeners.delete(listener);
    };
  },
  update: (patch: Partial<Reads>) => {
    fixture.current = { ...fixture.current, ...patch };
    fixture.listeners.forEach((listener) => listener());
  },
};

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { useSyncExternalStore } = await import("react");
  const { createTrpcUtils, idleQuery, modelProviderRouter, withFallback } =
    await import("../../../__tests__/support/langy-api-mock.ts");

  const trpcUtils = createTrpcUtils();
  const useReads = () => useSyncExternalStore(fixture.subscribe, fixture.read);

  const explicitApi: Record<string, unknown> = {
    langy: withFallback({
      list: {
        useInfiniteQuery: () => {
          const { conversations, list, placeholderConversations = [] } = useReads();
          const isPlaceholder = list === "placeholder";
          return {
            ...idleQuery(),
            data: {
              pages: [
                {
                  items: isPlaceholder ? placeholderConversations : conversations,
                  nextCursor: null,
                },
              ],
            },
            isFetched: !isPlaceholder,
            isPlaceholderData: isPlaceholder,
            fetchNextPage: () => Promise.resolve(),
            hasNextPage: false,
            isFetchingNextPage: false,
          };
        },
      },
      teamAccess: {
        useQuery: () => {
          const { teamAccess } = useReads();
          return teamAccess === "unanswered"
            ? { data: undefined, isSuccess: false, isError: false }
            : { data: teamAccess, isSuccess: true, isError: false };
        },
      },
      modelsAllowed: {
        useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
      },
      messages: {
        useQuery: () => ({ data: undefined, isLoading: false, isFetching: false, isError: false }),
      },
      onConversationUpdate: { useSubscription: () => undefined },
    }),
    useUtils: () => trpcUtils,
    useContext: () => trpcUtils,
    modelProvider: modelProviderRouter(),
  };

  return { api: withFallback(explicitApi) };
});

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
    return { id: "user-1", email: "ana@example.com" };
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

const teamMarker = () => screen.queryByRole("button", { name: /^Team/ });
const openChat = () => useLangyStore.getState().activeConversationId;

/** A person arriving in the project with nothing chosen yet, as on a first open. */
function arriveInProject() {
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    activeConversationId: null,
    activeConversationScope: null,
    historyLoadConversationId: null,
    awaitingOpeningChoice: true,
    draftVisibility: null,
    unconfirmedConversations: {},
    draft: "",
  });
}

beforeEach(() => {
  fixture.current = { conversations: [], teamAccess: "unanswered", list: "settled" };
  arriveInProject();
});

afterEach(() => {
  cleanup();
});

describe("given a team member opens Langy in a project", () => {
  describe("when the project has team conversations", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: { canTeam: true, members: TEAM },
        conversations: [
          row("private-newest", "private", 5_000),
          row("team-closed", "team", 4_000, "closed"),
          row("team-latest", "team", 3_000),
          row("team-older", "team", 1_000),
        ],
      };
    });

    /** @scenario "Opening Langy in a project shows the latest team conversation" */
    it("opens the most recent team conversation it can read", async () => {
      renderPanel();

      await waitFor(() => expect(openChat()).toBe("team-latest"));
    });

    /** @scenario "Opening Langy in a project shows the latest team conversation" */
    it("says Team in the header with the first faces and a count of the rest", async () => {
      renderPanel();

      await waitFor(() => expect(openChat()).toBe("team-latest"));
      const marker = await screen.findByRole("button", { name: /^Team/ });
      expect(marker).toHaveTextContent("Team");
      expect(within(marker).getByText("AL")).toBeInTheDocument();
      expect(within(marker).getByText("B")).toBeInTheDocument();
      expect(within(marker).getByText("C")).toBeInTheDocument();
      expect(within(marker).queryByText("D")).toBeNull();
      expect(within(marker).getByText("+1")).toBeInTheDocument();
    });

    /** @scenario "The Team marker lists the project's team members" */
    it("lists every team member, the reader marked as them, and Langy", async () => {
      renderPanel();

      await userEvent.click(await screen.findByRole("button", { name: /^Team/ }));

      const people = await screen.findByRole("list", { name: "Team members" });
      expect(
        within(people)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(["ALAna Lima (you)", "BBen", "CCarla", "DDan", "Langy"]);
    });
  });

  describe("when the project has no team conversation yet", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: { canTeam: true, members: TEAM },
        conversations: [row("private-1", "private", 2_000)],
      };
    });

    /** @scenario "A project with no team conversation yet opens on a new one" */
    it("opens an empty conversation marked Team", async () => {
      renderPanel();

      expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
      expect(openChat()).toBeNull();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
    });
  });

  describe("when they reload with a chat already open", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: { canTeam: true, members: TEAM },
        conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
      };
      // What a reload rehydrates: the chat and the scope it belongs to, with the scope not yet
      // announced in this page load.
      useLangyStore.setState({
        activeConversationId: "private-1",
        activeConversationScope: { userId: null, organizationId: null, projectId: PROJECT_ID },
        scopeAnnounced: false,
        awaitingOpeningChoice: false,
      });
    });

    /** @scenario A reload in the same browser session keeps the chosen conversation */
    it("keeps the chat they had open, without the Team marker", async () => {
      renderPanel();

      await screen.findByRole("button", { name: "New chat" });
      expect(openChat()).toBe("private-1");
      expect(teamMarker()).toBeNull();
    });
  });

  describe("when they come back in a new browser session with a private chat restored", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: { canTeam: true, members: TEAM },
        conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
      };
      // A new session's first load: last time's chat comes back and the rule is armed again.
      useLangyStore.setState({
        activeConversationId: "private-1",
        activeConversationScope: { userId: null, organizationId: null, projectId: PROJECT_ID },
        scopeAnnounced: false,
        awaitingOpeningChoice: true,
      });
    });

    /** @scenario A new browser session opens on the latest team conversation */
    it("opens the latest team conversation over the one restored from last time", async () => {
      renderPanel();

      await waitFor(() => expect(openChat()).toBe("team-latest"));
    });
  });

  describe("when the list still shows another project's conversations", () => {
    beforeEach(() => {
      fixture.current = {
        list: "placeholder",
        teamAccess: { canTeam: true, members: TEAM },
        conversations: [row("team-latest", "team", 3_000)],
        placeholderConversations: [row("other-project-team", "team", 9_000)],
      };
    });

    /** @scenario Langy waits for this project's conversation list before choosing */
    it("opens nothing until this project's list arrives, then its latest team chat", async () => {
      renderPanel();

      await screen.findByRole("button", { name: "New chat" });
      expect(openChat()).toBeNull();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);

      act(() => fixture.update({ list: "settled" }));

      await waitFor(() => expect(openChat()).toBe("team-latest"));
    });
  });

  describe("when they start typing before Langy knows whether team is on offer", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: "unanswered",
        conversations: [row("team-latest", "team", 3_000)],
      };
    });

    /** @scenario Words typed before Langy picks the opening conversation stay in the new chat */
    it("stays on the new chat with their words once the answer arrives", async () => {
      const user = userEvent.setup();
      renderPanel();
      await user.type(await screen.findByRole("textbox"), "why do refunds");

      act(() => fixture.update({ teamAccess: { canTeam: true, members: TEAM } }));

      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
      expect(openChat()).toBeNull();
      expect(useLangyStore.getState().draft).toBe("why do refunds");
    });
  });
});

describe("given team conversations are not on offer", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: { canTeam: false, members: [] },
      conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
    };
  });

  it("starts on a new chat with no Team marker, as before team Langy", async () => {
    renderPanel();

    await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
    expect(openChat()).toBeNull();
    expect(teamMarker()).toBeNull();
  });
});

describe("given the server has not answered whether team is on offer", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: "unanswered",
      conversations: [row("team-latest", "team", 3_000)],
    };
  });

  it("draws no Team chrome and opens nothing yet", async () => {
    renderPanel();

    await screen.findByRole("button", { name: "New chat" });
    expect(teamMarker()).toBeNull();
    expect(openChat()).toBeNull();
    expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
  });
});
