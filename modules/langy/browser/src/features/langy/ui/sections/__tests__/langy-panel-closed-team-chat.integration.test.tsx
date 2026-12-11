/**
 * Lost team access closes a team conversation: no messages, no composer, a way to private.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (Losing team membership closes team conversations)
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatTransport, UIMessage } from "ai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "project-demo";
const CLOSED_ID = "team-closed";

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

const transportRef = vi.hoisted(() => ({ current: null as ChatTransport<UIMessage> | null }));
const mutation = vi.hoisted(() => vi.fn());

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
    };
  },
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
  useFeatureFlag: () => ({ enabled: fixture.current.teamReleased, isLoading: false }),
}));

type Access = "open" | "closed";

interface ListRow {
  id: string;
  title: string;
  visibility: "team" | "private";
  access: Access;
  isShared: boolean;
  isOwn: boolean;
  messageCount: number;
  lastActivityAtMs: number;
}

const row = (
  id: string,
  visibility: ListRow["visibility"],
  access: Access,
  title = `Chat ${id}`,
): ListRow => ({
  id,
  title,
  visibility,
  access,
  isShared: false,
  isOwn: true,
  messageCount: access === "closed" ? 0 : 2,
  lastActivityAtMs: 1_000,
});

/** What the detail read answers for a conversation: its access, a failed read, or nothing yet. */
type DetailAnswer = Access | "error" | "pending";

/**
 * What the list and the detail read answer, and every conversation the detail and messages reads
 * were armed for.
 */
const fixture: {
  current: {
    conversations: ListRow[];
    /** Conversations the list has not loaded, which only the detail read knows. */
    unlisted: ListRow[];
    detailAccess: Record<string, DetailAnswer>;
    detailAskedFor: string[];
    messagesAskedFor: string[];
    /** Team Langy's release flag: a former member meets a closed team chat only while it is on. */
    teamReleased: boolean;
  };
} = {
  current: {
    conversations: [],
    unlisted: [],
    detailAccess: {},
    detailAskedFor: [],
    messagesAskedFor: [],
    teamReleased: true,
  },
};

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, modelProviderRouter, withFallback } =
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

  const explicitApi: Record<string, unknown> = {
    langy: withFallback({
      list: {
        useInfiniteQuery: () => ({
          ...idleQuery(),
          data: { pages: [{ items: fixture.current.conversations, nextCursor: null }] },
          fetchNextPage: () => Promise.resolve(),
          hasNextPage: false,
          isFetchingNextPage: false,
        }),
      },
      detail: {
        useQuery: (
          { conversationId }: { conversationId: string },
          { enabled }: { enabled: boolean },
        ) => {
          if (enabled) fixture.current.detailAskedFor.push(conversationId);
          const access = enabled ? fixture.current.detailAccess[conversationId] : undefined;
          if (access === "error") {
            return { ...idleQuery(), isError: true, error: new Error("down") };
          }
          if (access === "pending") return { ...idleQuery(), isLoading: true, isFetched: false };
          const known = [...fixture.current.conversations, ...fixture.current.unlisted].find(
            ({ id }) => id === conversationId,
          );
          return access && known
            ? { ...idleQuery(), data: { ...known, access, status: "idle" }, isSuccess: true }
            : idleQuery();
        },
      },
      teamAccess: {
        useQuery: () => ({
          data: {
            canTeam: false,
            members: [],
            membersTruncated: false,
            latestTeamConversationId: null,
          },
          isSuccess: true,
        }),
      },
      modelsAllowed: {
        useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
      },
      messages: {
        useQuery: (
          { conversationId }: { conversationId: string },
          { enabled }: { enabled: boolean },
        ) => {
          if (enabled) fixture.current.messagesAskedFor.push(conversationId);
          return { data: undefined, isLoading: false, isFetching: false, isError: false };
        },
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
    return { id: "user-1", email: "dan@example.com" };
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

/** A former team member opening Langy on the team conversation they had open, as on a reload. */
function openOn(conversationId: string) {
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    activeConversationId: conversationId,
    activeConversationScope: { userId: null, organizationId: null, projectId: PROJECT_ID },
    scopeAnnounced: false,
    historyLoadConversationId: null,
    awaitingOpeningChoice: false,
    draftVisibility: null,
    unconfirmedConversations: {},
    startedVisibility: {},
  });
}

const closedNotice = () =>
  screen.queryByRole("heading", { name: "This team conversation is closed" });
const startPrivate = () => screen.findByRole("button", { name: "Start a private conversation" });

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

beforeEach(() => {
  fixture.current = {
    conversations: [],
    unlisted: [],
    detailAccess: {},
    detailAskedFor: [],
    messagesAskedFor: [],
    teamReleased: true,
  };
  transportRef.current = null;
  mutation.mockReset();
  mutation.mockResolvedValue({ conversationId: "conv-new", turnId: "turn-1" });
});

afterEach(() => {
  cleanup();
});

describe("given a former team member who wrote in a team conversation", () => {
  beforeEach(() => {
    fixture.current.conversations = [
      row(CLOSED_ID, "team", "closed", "Why refunds escalate"),
      row("private-1", "private", "open"),
    ];
    fixture.current.detailAccess = { [CLOSED_ID]: "closed" };
    openOn(CLOSED_ID);
  });

  describe("when they open Langy on that conversation", () => {
    /** @scenario "A team conversation shows as closed to someone who lost access" */
    it("shows it as closed, says why, and never asks for its messages", async () => {
      renderPanel();

      expect(await startPrivate()).toBeInTheDocument();
      expect(closedNotice()).toBeInTheDocument();
      expect(
        screen.getByText("You're no longer on this project's team, so its messages are hidden."),
      ).toBeInTheDocument();
      expect(fixture.current.messagesAskedFor).not.toContain(CLOSED_ID);
    });

    /** @scenario "A team conversation shows as closed to someone who lost access" */
    it("offers no composer, keeps its title, and wears the Team chip with no faces or members list", async () => {
      renderPanel();

      await startPrivate();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByTitle("Why refunds escalate")).toBeInTheDocument();
      expect(screen.getByText("Team")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Team/ })).toBeNull();
    });

    /** @scenario "A former team member can still chat privately" */
    it("starts a private conversation from its offer with their first message", async () => {
      const user = userEvent.setup();
      renderPanel();

      await user.click(await startPrivate());

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().draftVisibility).toBe("private");
      await waitFor(() => expect(closedNotice()).toBeNull());
      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(screen.queryByText("Team")).toBeNull();

      await sendFirstMessage();
      expect(createInput()).toMatchObject({ visibility: "private" });
      expect(mutation).not.toHaveBeenCalledWith("langy.continueConversation", expect.anything());
    });
  });
});

describe("given a team conversation whose list row is still open", () => {
  beforeEach(() => {
    fixture.current.conversations = [row(CLOSED_ID, "team", "open", "Why refunds escalate")];
    openOn(CLOSED_ID);
  });

  describe("when its detail read answers closed, as after access is lost while it is open", () => {
    beforeEach(() => {
      fixture.current.detailAccess = { [CLOSED_ID]: "closed" };
    });

    it("switches the body to closed", async () => {
      renderPanel();

      expect(await startPrivate()).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).toBeNull();
    });
  });

  describe("when its detail read answers open", () => {
    beforeEach(() => {
      fixture.current.detailAccess = { [CLOSED_ID]: "open" };
    });

    it("shows the conversation as before and reads its messages", async () => {
      renderPanel();

      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(closedNotice()).toBeNull();
      expect(fixture.current.messagesAskedFor).toContain(CLOSED_ID);
    });
  });

  describe("when its detail read fails", () => {
    beforeEach(() => {
      fixture.current.detailAccess = { [CLOSED_ID]: "error" };
    });

    it("keeps it open as the list says, with its composer and messages", async () => {
      renderPanel();

      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(closedNotice()).toBeNull();
      expect(fixture.current.messagesAskedFor).toContain(CLOSED_ID);
    });
  });
});

describe("given a team conversation whose list row is closed", () => {
  beforeEach(() => {
    fixture.current.conversations = [row(CLOSED_ID, "team", "closed", "Why refunds escalate")];
    fixture.current.detailAccess = { [CLOSED_ID]: "error" };
    openOn(CLOSED_ID);
  });

  describe("when its detail read fails", () => {
    it("keeps it closed as the list says, and never asks for its messages", async () => {
      renderPanel();

      expect(await startPrivate()).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(fixture.current.messagesAskedFor).not.toContain(CLOSED_ID);
    });
  });
});

describe("given team conversations are not on offer, as with team Langy off", () => {
  beforeEach(() => {
    fixture.current.teamReleased = false;
  });

  describe("when Langy opens on a private conversation", () => {
    beforeEach(() => {
      fixture.current.conversations = [row("private-1", "private", "open")];
      openOn("private-1");
    });

    it("never reads its detail, since only a team conversation can close", async () => {
      renderPanel();

      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(fixture.current.detailAskedFor).toEqual([]);
    });
  });

  describe("when Langy opens on a private conversation the list does not hold", () => {
    beforeEach(() => {
      fixture.current.unlisted = [row("not-listed", "private", "open")];
      fixture.current.detailAccess = { "not-listed": "open" };
      openOn("not-listed");
    });

    it("shows it with its composer and messages, without reading its detail", async () => {
      renderPanel();

      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(fixture.current.detailAskedFor).toEqual([]);
      expect(fixture.current.messagesAskedFor).toContain("not-listed");
    });
  });
});

describe("given a former team member reopens a team conversation the list has not loaded", () => {
  beforeEach(() => {
    fixture.current.conversations = [row("private-1", "private", "open")];
    fixture.current.unlisted = [row(CLOSED_ID, "team", "closed", "Why refunds escalate")];
    openOn(CLOSED_ID);
  });

  describe("when its detail read answers closed", () => {
    beforeEach(() => {
      fixture.current.detailAccess = { [CLOSED_ID]: "closed" };
    });

    /** @scenario A closed team conversation the recent list does not hold still shows as closed */
    it("shows it as closed and never asks for its messages", async () => {
      renderPanel();

      expect(await startPrivate()).toBeInTheDocument();
      expect(closedNotice()).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(fixture.current.messagesAskedFor).not.toContain(CLOSED_ID);
    });
  });

  describe("when its detail read has not answered yet", () => {
    beforeEach(() => {
      fixture.current.detailAccess = { [CLOSED_ID]: "pending" };
    });

    /** @scenario Langy shows no messages or composer until it knows a restored conversation is open */
    it("shows neither its messages nor the composer yet", async () => {
      renderPanel();

      await waitFor(() => expect(fixture.current.detailAskedFor).toContain(CLOSED_ID));
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(closedNotice()).toBeNull();
      expect(fixture.current.messagesAskedFor).not.toContain(CLOSED_ID);
    });
  });
});
