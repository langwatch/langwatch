/**
 * Team Langy opens on the latest team conversation, wears the Team marker and lists who is in it;
 * a new chat's first message waits for team access only while team Langy is released.
 * @vitest-environment jsdom
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { clearReaderUiStorage, setUiStorageReader } from "@langwatch/browser-host/storage";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useEffect } from "react";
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

/**
 * The chat engine: one send spy, and messages the panel applies through `setMessages` as the
 * real engine holds them, so a test can see an opened conversation's transcript.
 */
const chat = vi.hoisted(() => ({
  sendMessage: vi.fn(() => Promise.resolve()),
  messages: [] as unknown[],
  version: 0,
  listeners: new Set<() => void>(),
}));

vi.mock("@ai-sdk/react", async () => {
  const React = await import("react");
  return {
    useChat: () => {
      React.useSyncExternalStore(
        (notify: () => void) => {
          chat.listeners.add(notify);
          return () => chat.listeners.delete(notify);
        },
        () => chat.version,
        () => chat.version,
      );
      return {
        messages: chat.messages,
        sendMessage: chat.sendMessage,
        stop: vi.fn(),
        status: "ready",
        setMessages: (messages: unknown[]) => {
          chat.messages = messages;
          chat.version++;
          chat.listeners.forEach((notify) => notify());
        },
        error: undefined,
        clearError: vi.fn(),
        regenerate: vi.fn(),
      };
    },
  };
});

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

// Only team Langy's own release flag is read from the fixture; every other flag is off.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (token: { name: string }) => ({
    enabled: token.name === "release_langy_team_enabled" && fixture.current.teamReleased === true,
    isLoading: fixture.current.flagLoading === true,
  }),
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
  isOwn = true,
): ListRow => ({
  id,
  title: `Chat ${id}`,
  visibility,
  access,
  isShared: false,
  isOwn,
  messageCount: 2,
  lastActivityAtMs,
});

const TEAM = [
  { userId: "user-1", name: "Ana Lima", image: null },
  { userId: "user-2", name: "Ben", image: null },
  { userId: "user-3", name: "Carla", image: null },
  { userId: "user-4", name: "Dan", image: null },
];

interface TeamAnswer {
  canTeam: boolean;
  members: typeof TEAM;
  membersTruncated?: boolean;
  latestTeamConversationId: string | null;
}

/** The server's answer for a team member, naming the project's latest team conversation. */
const teamAnswer = (latestTeamConversationId: string | null): TeamAnswer => ({
  canTeam: true,
  members: TEAM,
  membersTruncated: false,
  latestTeamConversationId,
});

const NO_TEAM_ANSWER: TeamAnswer = {
  canTeam: false,
  members: [],
  membersTruncated: false,
  latestTeamConversationId: null,
};

interface Reads {
  conversations: ListRow[];
  /** Not asked yet, on its way, failed, or the server's answer. */
  teamAccess: TeamAnswer | "unanswered" | "loading" | "failed";
  /** The text of the one message a conversation's history holds, by conversation id. */
  history?: Record<string, string>;
  /** What the detail read answers for a conversation the list may not hold. */
  details?: Record<string, Pick<ListRow, "visibility" | "access">>;
  /** Answered for this project, another project's rows standing in, or not fetched yet. */
  list: "settled" | "placeholder" | "unfetched";
  placeholderConversations?: ListRow[];
  /** `release_langy_team_enabled`; off unless a test turns it on. */
  teamReleased?: boolean;
  /** The release flag itself has not answered yet. */
  flagLoading?: boolean;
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
          const items = isPlaceholder ? placeholderConversations : conversations;
          return {
            ...idleQuery(),
            data: { pages: [{ items: list === "unfetched" ? [] : items, nextCursor: null }] },
            isFetched: list === "settled",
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
          if (teamAccess === "unanswered") {
            return { data: undefined, isSuccess: false, isError: false, isLoading: false };
          }
          if (teamAccess === "loading") {
            return { data: undefined, isSuccess: false, isError: false, isLoading: true };
          }
          if (teamAccess === "failed") {
            return { data: undefined, isSuccess: false, isError: true, isLoading: false };
          }
          return { data: teamAccess, isSuccess: true, isError: false, isLoading: false };
        },
      },
      detail: {
        useQuery: ({ conversationId }: { conversationId: string }) => {
          const answer = useReads().details?.[conversationId];
          if (!answer) return idleQuery();
          const listed = row(conversationId, answer.visibility, 1_000, answer.access);
          const data = { ...listed, status: "idle" };
          return { ...idleQuery(), data, isSuccess: true };
        },
      },
      modelsAllowed: {
        useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
      },
      messages: {
        useQuery: ({ conversationId }: { conversationId: string }) => {
          const text = useReads().history?.[conversationId];
          const data = text
            ? {
                messages: [
                  {
                    id: "m1",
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
          };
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
import { LangyHostProvider } from "../../../../../model/langy-host.ts";
import { useLangyMessageQueue } from "../../../../composer/behavior/langy-message-queue.store.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
import {
  HOST_PROJECT_ID as PROJECT_ID,
  langyHostFixture,
} from "../../../__tests__/support/langy-host-fixture.ts";
import { LangySidecar } from "../langy-panel.tsx";

/** The panel as the app mounts it, in a team member's host; `panel` may wrap it. */
function renderPanel({ panel = <LangySidecar /> }: { panel?: ReactNode } = {}) {
  return renderWithDesignSystem(
    <LangyHostProvider value={langyHostFixture()}>
      <LangyProvider>{panel}</LangyProvider>
    </LangyHostProvider>,
  );
}

/** The layout announces the full scope after the panel announced the project, as on a load. */
function LayoutAnnouncingScope({ children }: { children: ReactNode }) {
  useEffect(() => {
    useLangyStore
      .getState()
      .resetForScope({ userId: "user-1", organizationId: "org-1", projectId: PROJECT_ID });
  }, []);
  return children;
}

const teamMarker = () => screen.queryByRole("button", { name: /^Team/ });
const openChat = () => useLangyStore.getState().activeConversationId;
const awaitingOpeningChoice = () => useLangyStore.getState().awaitingOpeningChoice;
const sentTexts = () =>
  chat.sendMessage.mock.calls.map(
    (call: unknown[]) => (call[0] as { parts: { text: string }[] }).parts[0]?.text,
  );
const queuedTexts = () => useLangyMessageQueue.getState().messages.map(({ text }) => text);

/** Types into the composer and presses Enter, as the person sends. */
async function sendFromComposer(text: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox"), `${text}{Enter}`);
}

/** A page load in this browser session: the reader's saved state is read back, unannounced. */
function reloadPage() {
  setUiStorageReader(undefined);
  setUiStorageReader("reader-1");
  useLangyStore.setState({ scopeAnnounced: false });
}

/** A team member picks `conversationId` in the project, which settles the opening for today. */
function pickInThisSession(conversationId: string) {
  window.sessionStorage.clear();
  setUiStorageReader("reader-1");
  arriveInProject();
  useLangyStore.getState().resetForProject(PROJECT_ID);
  useLangyStore.getState().selectConversation(conversationId);
}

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
    startedVisibility: {},
    draft: "",
    turnPhase: "idle",
    pendingPrompt: null,
    pendingPromptContinues: false,
    askOrigin: null,
  });
}

beforeEach(() => {
  fixture.current = { conversations: [], teamAccess: "unanswered", list: "settled" };
  arriveInProject();
  useLangyMessageQueue.setState({ messages: [], held: {} });
  chat.sendMessage.mockClear();
  chat.messages = [];
});

afterEach(() => {
  cleanup();
});

describe("given a team member opens Langy in a project", () => {
  describe("when the project has team conversations", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: teamAnswer("team-latest"),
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
        teamAccess: teamAnswer(null),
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

  describe("when the latest team conversation is older than every chat the list has loaded", () => {
    beforeEach(() => {
      fixture.current = {
        list: "unfetched",
        teamAccess: teamAnswer("team-far"),
        conversations: [],
      };
    });

    /** @scenario Langy opens on the latest team conversation even when it is not among the recent chats shown */
    it("opens the one the server names, without waiting for the list", async () => {
      renderPanel();

      await waitFor(() => expect(openChat()).toBe("team-far"));
      expect(awaitingOpeningChoice()).toBe(false);
    });
  });

  describe("when they reload on a team chat the list has not loaded", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: teamAnswer("team-latest"),
        conversations: [row("team-latest", "team", 3_000)],
        details: { "team-far": { visibility: "team", access: "open" } },
        teamReleased: true,
      };
      pickInThisSession("team-far");
    });

    afterEach(() => {
      clearReaderUiStorage();
      window.sessionStorage.clear();
    });

    /** @scenario A restored team conversation the recent list does not hold keeps its Team marker */
    it("keeps that chat open and wears the Team marker its detail read gives it", async () => {
      reloadPage();
      renderPanel();

      expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
      expect(openChat()).toBe("team-far");
    });
  });

  describe("when they picked a private chat in this session", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: teamAnswer("team-latest"),
        conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
      };
      pickInThisSession("private-1");
    });

    afterEach(() => {
      clearReaderUiStorage();
      window.sessionStorage.clear();
    });

    describe("and reload the page", () => {
      /** @scenario A reload in the same browser session keeps the chosen conversation */
      it("keeps the chat they had open, without the Team marker", async () => {
        reloadPage();
        renderPanel();

        await screen.findByRole("button", { name: "New chat" });
        expect(openChat()).toBe("private-1");
        expect(awaitingOpeningChoice()).toBe(false);
        expect(teamMarker()).toBeNull();
      });
    });

    describe("and come back in a new browser session", () => {
      /** @scenario A new browser session opens on the latest team conversation */
      it("opens the latest team conversation over the one restored from last time", async () => {
        window.sessionStorage.clear();
        reloadPage();
        expect(openChat()).toBe("private-1");

        renderPanel();

        await waitFor(() => expect(openChat()).toBe("team-latest"));
      });
    });
  });

  describe("when a later scope announcement wipes the choice the rule just made", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: teamAnswer("team-latest"),
        conversations: [row("team-latest", "team", 3_000)],
      };
    });

    /** @scenario "Opening Langy in a project shows the latest team conversation" */
    it("chooses again, though every read it decides on looks unchanged", async () => {
      renderPanel({
        panel: (
          <LayoutAnnouncingScope>
            <LangySidecar />
          </LayoutAnnouncingScope>
        ),
      });

      await waitFor(() => expect(openChat()).toBe("team-latest"));
      expect(useLangyStore.getState().activeConversationScope?.userId).toBe("user-1");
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

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
      expect(openChat()).toBeNull();
      expect(useLangyStore.getState().draft).toBe("why do refunds");
    });
  });

  describe("when a message of another conversation is queued as Langy learns about team", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: "unanswered",
        conversations: [row("team-latest", "team", 3_000)],
      };
    });

    /** @scenario "Words typed before Langy picks the opening conversation stay in the new chat" */
    it("still opens the latest team conversation: only the new chat's words hold it", async () => {
      renderPanel();
      await screen.findByRole("button", { name: "New chat" });
      act(() =>
        useLangyMessageQueue
          .getState()
          .enqueue({ id: "queued-1", conversationId: "conv-x", text: "elsewhere", images: [] }),
      );

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(openChat()).toBe("team-latest"));
    });
  });

  describe("when the team access read fails", () => {
    beforeEach(() => {
      fixture.current = {
        list: "settled",
        teamAccess: "failed",
        teamReleased: true,
        conversations: [row("team-latest", "team", 3_000)],
      };
    });

    /** @scenario A failed team access read leaves the opening to the next try */
    it("leaves the opening rule armed, then opens the latest team chat once a retry answers", async () => {
      renderPanel();

      await screen.findByRole("button", { name: "New chat" });
      expect(teamMarker()).toBeNull();
      expect(openChat()).toBeNull();
      expect(awaitingOpeningChoice()).toBe(true);

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(openChat()).toBe("team-latest"));
    });

    /** @scenario A failed team access read leaves the opening to the next try */
    it("keeps a listed private chat the member picked open when team access answers later", async () => {
      fixture.update({ conversations: [row("private-picked", "private", 1_000)] });
      renderPanel();
      await screen.findByRole("button", { name: "New chat" });
      act(() => useLangyStore.getState().selectConversation("private-picked"));
      expect(openChat()).toBe("private-picked");

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));
      await act(async () => {});

      expect(openChat()).toBe("private-picked");
      expect(teamMarker()).toBeNull();
    });

    // This half proves the panel sends at once and swaps nothing; the transport's private
    // visibility is bound in langy-panel-private-only.
    /** @scenario A failed team access read leaves the opening to the next try */
    /** @scenario "A first message sent after a failed team access read starts a plain private chat" */
    it("sends a first message at once as a plain new chat, and a later answer never swaps it away", async () => {
      // The mocked engine never reaches the transport, so it names the chat as the server does:
      // a private one, sent while team access had failed.
      chat.sendMessage.mockImplementationOnce(() => {
        useLangyStore.getState().beginTurn({
          conversationId: "started-private",
          turnId: "turn-1",
          visibility: "private",
        });
        return Promise.resolve();
      });
      renderPanel();

      await sendFromComposer("why do refunds escalate?");

      await waitFor(() => expect(sentTexts()).toEqual(["why do refunds escalate?"]));
      expect(queuedTexts()).toEqual([]);
      expect(teamMarker()).toBeNull();
      const startedChat = openChat();
      expect(startedChat).toBe("started-private");
      expect(awaitingOpeningChoice()).toBe(false);

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(teamMarker()).toBeNull());
      expect(openChat()).toBe(startedChat);
      expect(sentTexts()).toEqual(["why do refunds escalate?"]);
    });
  });
});

describe("given a team member opens on a team conversation a teammate started", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: teamAnswer("team-theirs"),
      teamReleased: true,
      conversations: [row("team-theirs", "team", 3_000, "open", false)],
      history: { "team-theirs": "why do refunds escalate?" },
    };
  });

  // Only its starter can post until phase 4 (langwatch/tasks#1420, ADR-232 d9, Assumed interim).
  /** @scenario A team member reads a team conversation someone else started but cannot post in it yet */
  it("shows its messages and a notice instead of a composer, and offers their own team chat", async () => {
    const user = userEvent.setup();
    renderPanel();

    await waitFor(() => expect(openChat()).toBe("team-theirs"));
    await waitFor(() => expect(document.body.textContent).toContain("why do refunds escalate?"));
    expect(
      await screen.findByText("Only the person who started this chat can post in it for now."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();

    await user.click(screen.getByRole("button", { name: "New team conversation" }));

    expect(openChat()).toBeNull();
    expect(useLangyStore.getState().draftVisibility).toBe("team");
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    expect(
      screen.queryByText("Only the person who started this chat can post in it for now."),
    ).toBeNull();
  });
});

describe("given team Langy is released and team access is still on its way", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: "loading",
      teamReleased: true,
      conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
    };
  });

  describe("when a team member sends the first message of a new chat", () => {
    /** @scenario A message sent before Langy knows whether team is on offer waits for the answer */
    it("holds it in the queue and starts no turn", async () => {
      renderPanel();

      await sendFromComposer("why do refunds escalate?");

      expect(sentTexts()).toEqual([]);
      expect(queuedTexts()).toEqual(["why do refunds escalate?"]);
    });

    /** @scenario A message sent before Langy knows whether team is on offer waits for the answer */
    it("keeps the new chat once the answer arrives, and sends the message there", async () => {
      renderPanel();
      await sendFromComposer("why do refunds escalate?");

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(sentTexts()).toEqual(["why do refunds escalate?"]));
      expect(openChat()).toBeNull();
      expect(awaitingOpeningChoice()).toBe(false);
      expect(queuedTexts()).toEqual([]);
    });
  });

  describe("when their held first message waits for Send now", () => {
    /** Queued once the panel has announced its project: arriving in a project empties the queue. */
    async function holdFirstMessage() {
      await screen.findByRole("button", { name: "New chat" });
      act(() =>
        useLangyMessageQueue.setState({
          messages: [{ id: "queued-1", conversationId: null, text: "why?", images: [] }],
          held: { "": true },
        }),
      );
    }

    /** @scenario Send now waits while Langy does not know whether team is on offer */
    it("cannot be sent until the answer arrives, and keeps the message meanwhile", async () => {
      const user = userEvent.setup();
      renderPanel();
      await holdFirstMessage();

      expect(await screen.findByRole("button", { name: "Send now" })).toBeDisabled();
      expect(queuedTexts()).toEqual(["why?"]);
      expect(sentTexts()).toEqual([]);

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Send now" })).toBeEnabled());
      await user.click(screen.getByRole("button", { name: "Send now" }));

      await waitFor(() => expect(sentTexts()).toEqual(["why?"]));
      expect(openChat()).toBeNull();
    });
  });

  describe("when they ask Langy a question from a page", () => {
    /** @scenario A question asked from a page before Langy knows whether team is on offer waits for the answer */
    it("waits, then starts the new conversation once the answer arrives", async () => {
      renderPanel();
      await screen.findByRole("button", { name: "New chat" });

      act(() => useLangyStore.getState().askLangy("why did this trace fail?", "trace-page"));

      expect(sentTexts()).toEqual([]);
      expect(useLangyStore.getState().pendingPrompt).toBe("why did this trace fail?");

      act(() => fixture.update({ teamAccess: teamAnswer("team-latest") }));

      await waitFor(() => expect(sentTexts()).toEqual(["why did this trace fail?"]));
      expect(openChat()).toBeNull();
    });
  });

  describe("when a conversation is already open", () => {
    async function renderOn(conversationId: string) {
      renderPanel();
      await screen.findByRole("button", { name: "New chat" });
      act(() => useLangyStore.getState().selectConversation(conversationId));
    }

    /** @scenario A message in a conversation already open never waits for team access */
    it("sends a message typed in it at once", async () => {
      await renderOn("private-1");

      await sendFromComposer("and last week?");

      expect(sentTexts()).toEqual(["and last week?"]);
      expect(queuedTexts()).toEqual([]);
    });

    /** @scenario A message in a conversation already open never waits for team access */
    it("sends a follow-up asked from the page it started on at once", async () => {
      await renderOn("private-1");
      act(() =>
        useLangyStore.setState({
          askOrigin: { from: "trace-page", conversationId: "private-1", at: Date.now() },
        }),
      );

      act(() => useLangyStore.getState().askLangy("and the one before?", "trace-page"));

      await waitFor(() => expect(sentTexts()).toEqual(["and the one before?"]));
      expect(openChat()).toBe("private-1");
    });
  });
});

describe("given the release flag has not answered yet", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: "unanswered",
      teamReleased: false,
      flagLoading: true,
      conversations: [row("team-latest", "team", 3_000)],
    };
  });

  /** @scenario A message sent before Langy knows whether team is on offer waits for the answer */
  it("holds the first message until the flag and team access answer, then starts the team chat", async () => {
    renderPanel();

    await sendFromComposer("why do refunds escalate?");

    expect(sentTexts()).toEqual([]);
    expect(queuedTexts()).toEqual(["why do refunds escalate?"]);

    act(() =>
      fixture.update({
        flagLoading: false,
        teamReleased: true,
        teamAccess: teamAnswer("team-latest"),
      }),
    );

    await waitFor(() => expect(sentTexts()).toEqual(["why do refunds escalate?"]));
    expect(await screen.findByRole("button", { name: /^Team/ })).toBeInTheDocument();
    expect(queuedTexts()).toEqual([]);
  });
});

describe("given the release flag has not answered yet and then answers off", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: "unanswered",
      teamReleased: false,
      flagLoading: true,
      conversations: [row("team-latest", "team", 3_000)],
    };
  });

  /** @scenario A message sent before the release flag answers waits, then is sent when it answers off */
  it("holds the first message, then sends it as a plain new chat with no Team marker", async () => {
    renderPanel();

    await sendFromComposer("why do refunds escalate?");

    expect(sentTexts()).toEqual([]);
    expect(queuedTexts()).toEqual(["why do refunds escalate?"]);

    act(() => fixture.update({ flagLoading: false, teamReleased: false }));

    await waitFor(() => expect(sentTexts()).toEqual(["why do refunds escalate?"]));
    expect(queuedTexts()).toEqual([]);
    expect(teamMarker()).toBeNull();
  });
});

describe("given team Langy is not released and team access is still on its way", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: "loading",
      teamReleased: false,
      conversations: [row("private-1", "private", 2_000)],
    };
  });

  /** @scenario While team Langy is off, a first message never waits for team access */
  it("sends the first message of a new chat at once", async () => {
    renderPanel();

    await sendFromComposer("why do refunds escalate?");

    expect(sentTexts()).toEqual(["why do refunds escalate?"]);
    expect(queuedTexts()).toEqual([]);
  });
});

describe("given team conversations are not on offer", () => {
  beforeEach(() => {
    fixture.current = {
      list: "settled",
      teamAccess: NO_TEAM_ANSWER,
      conversations: [row("team-latest", "team", 3_000), row("private-1", "private", 2_000)],
    };
  });

  /** @scenario "Without team on offer, Langy opens a plain new chat at once" */
  it("starts on a new chat with no Team marker, as before team Langy", async () => {
    renderPanel();

    await waitFor(() => expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false));
    expect(openChat()).toBeNull();
    expect(teamMarker()).toBeNull();
  });

  /** @scenario "Without team on offer, Langy opens a plain new chat at once" */
  it("decides at once, without waiting for this project's list", async () => {
    fixture.current = { ...fixture.current, list: "placeholder", placeholderConversations: [] };
    renderPanel();

    await waitFor(() => expect(awaitingOpeningChoice()).toBe(false));
    expect(openChat()).toBeNull();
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

  /** @scenario "Before the server answers, Langy draws no Team chrome and opens nothing" */
  it("draws no Team chrome and opens nothing yet", async () => {
    renderPanel();

    await screen.findByRole("button", { name: "New chat" });
    expect(teamMarker()).toBeNull();
    expect(openChat()).toBeNull();
    expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
  });
});
