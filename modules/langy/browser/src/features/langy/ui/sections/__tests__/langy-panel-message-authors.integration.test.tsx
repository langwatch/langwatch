/**
 * @vitest-environment jsdom
 * Team messages name their author or "Unknown author". Spec: specs/langy/team-conversation.feature
 * (Rule: Several people talk with Langy in one team conversation); private ones name nobody.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { LangyConversationMessagesDto, LangyMessageDto } from "@langwatch/langy-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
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
 * The chat engine: messages the panel applies through `setMessages`, and a send that puts the
 * person's message in the transcript the way the real engine does before anything is read back.
 */
const chat = vi.hoisted(() => {
  const state = { messages: [] as unknown[], version: 0, listeners: new Set<() => void>() };
  const apply = (messages: unknown[]) => {
    state.messages = messages;
    state.version++;
    state.listeners.forEach((notify) => notify());
  };
  const sendMessage = vi.fn((message: { parts: unknown[] }) => {
    apply([...state.messages, { id: `sent-${state.version}`, role: "user", parts: message.parts }]);
    return Promise.resolve();
  });
  return Object.assign(state, { apply, sendMessage });
});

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
        setMessages: chat.apply,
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

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (token: { name: string }) => ({
    enabled: token.name === "release_langy_team_enabled",
    isLoading: false,
  }),
}));

const ANA = { userId: "user-1", name: "Ana Lima", image: null };
const BEN = { userId: "user-2", name: "Ben", image: null };

type Visibility = "team" | "private";

/** The open conversation: its kind, and the message rows its history read answers with. */
const open: {
  id: string;
  visibility: Visibility;
  history: LangyConversationMessagesDto | undefined;
} = { id: "chat-1", visibility: "team", history: undefined };

vi.mock("../../../../../behavior/langy-api.ts", async () => {
  const { createTrpcUtils, idleQuery, modelProviderRouter, withFallback } =
    await import("../../../__tests__/support/langy-api-mock.ts");
  const trpcUtils = createTrpcUtils();
  const listed = () => ({
    id: open.id,
    title: "Refunds",
    visibility: open.visibility,
    access: "open",
    isShared: false,
    isOwn: open.visibility === "private",
    messageCount: open.history?.messages.length ?? 0,
    lastActivityAtMs: 1_000,
  });
  const explicitApi: Record<string, unknown> = {
    langy: withFallback({
      list: {
        useInfiniteQuery: () => ({
          ...idleQuery(),
          data: { pages: [{ items: [listed()], nextCursor: null }] },
          isFetched: true,
          isPlaceholderData: false,
          fetchNextPage: () => Promise.resolve(),
          hasNextPage: false,
          isFetchingNextPage: false,
        }),
      },
      teamAccess: {
        useQuery: () => ({
          data: {
            canTeam: true,
            members: [ANA, BEN],
            membersTruncated: false,
            latestTeamConversationId: open.visibility === "team" ? open.id : null,
          },
          isSuccess: true,
          isError: false,
          isLoading: false,
        }),
      },
      detail: {
        useQuery: () => ({
          ...idleQuery(),
          data: { ...listed(), status: "idle" },
          isSuccess: true,
        }),
      },
      modelsAllowed: {
        useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
      },
      messages: {
        useQuery: () => ({
          data: open.history,
          isLoading: false,
          isFetching: false,
          isError: false,
          isSuccess: !!open.history,
          isFetched: !!open.history,
        }),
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
  HOST_PROJECT_ID,
  langyHostFixture,
} from "../../../__tests__/support/langy-host-fixture.ts";
import { LangySidecar } from "../langy-panel.tsx";

function message(
  id: string,
  role: LangyMessageDto["role"],
  text: string,
  author: LangyMessageDto["author"] = null,
): LangyMessageDto {
  return { id, role, parts: [{ type: "text", text }], createdAtMs: 0, author };
}

function history(messages: LangyMessageDto[]): LangyConversationMessagesDto {
  return {
    messages,
    lastError: null,
    isTurnInFlight: false,
    inFlightTurnId: null,
    shouldAskFeedback: false,
    eventCursor: null,
    currentTurnId: null,
    lastModel: null,
  };
}

/** The panel open on `open` in the host's project, read by `reader`. */
function renderPanel({ reader = ANA }: { reader?: typeof ANA } = {}) {
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    activeConversationId: null,
    activeConversationScope: null,
    historyLoadConversationId: null,
    draftVisibility: null,
    unconfirmedConversations: {},
    startedVisibility: {},
    draft: "",
    turnPhase: "idle",
    pendingPrompt: null,
    pendingPromptContinues: false,
    askOrigin: null,
  });
  useLangyStore.getState().resetForProject(HOST_PROJECT_ID);
  useLangyStore.getState().selectConversation(open.id);
  return renderWithDesignSystem(
    <LangyHostProvider
      value={langyHostFixture({
        currentUser: () => ({ id: reader.userId, name: reader.name, email: null }),
      })}
    >
      <LangyProvider>
        <LangySidecar />
      </LangyProvider>
    </LangyHostProvider>,
  );
}

/** The name each author line above a message shows, in transcript order. */
const authorNames = () =>
  screen
    .queryAllByTestId("langy-message-author")
    .map((line) => line.querySelector("p")?.textContent ?? null);

beforeEach(() => {
  open.id = "chat-1";
  open.visibility = "team";
  open.history = undefined;
  chat.messages = [];
  chat.sendMessage.mockClear();
  useLangyMessageQueue.setState({ messages: [], held: {} });
});

afterEach(() => {
  cleanup();
});

describe("given a team conversation two members wrote in", () => {
  beforeEach(() => {
    open.history = history([
      message("m1", "user", "why do refunds escalate?", BEN),
      message("m2", "assistant", "Refunds over the limit go to a person."),
      message("m3", "user", "which ones are stuck?", ANA),
    ]);
  });

  /** @scenario "Every message shows who wrote it" */
  it("shows each question under its author's name, and Langy's answer under none", async () => {
    renderPanel();

    await waitFor(() => expect(authorNames()).toEqual(["Ben", "Ana Lima"]));
    expect(screen.getByText("Refunds over the limit go to a person.")).toBeInTheDocument();
  });
});

describe("given a team conversation holding messages whose author's account was deleted", () => {
  beforeEach(() => {
    open.history = history([
      message("m1", "user", "who closed this?", { userId: "gone", name: null, image: null }),
      message("m2", "user", "an old question", { userId: "gone-starter", name: null, image: null }),
      message("m3", "user", "still here", { userId: "former", name: "Cy Former", image: null }),
    ]);
  });

  /** @scenario "A message from a deleted account shows as from an unknown author" */
  it("shows Unknown author, and a former member who still has an account by name", async () => {
    renderPanel();

    await waitFor(() =>
      expect(authorNames()).toEqual(["Unknown author", "Unknown author", "Cy Former"]),
    );
  });

  /** @scenario "A message from a deleted account shows as from an unknown author" */
  it("draws a plain placeholder for an unknown author, with no initials", async () => {
    renderPanel();

    const [unknown] = await screen.findAllByTestId("langy-message-author");
    expect(unknown?.textContent).toBe("Unknown author");
  });
});

describe("given a private conversation", () => {
  it("names nobody above its messages", async () => {
    open.visibility = "private";
    open.history = history([
      message("m1", "user", "why do refunds escalate?"),
      message("m2", "assistant", "Refunds over the limit go to a person."),
    ]);
    renderPanel();

    await waitFor(() => expect(screen.getByText("why do refunds escalate?")).toBeInTheDocument());
    expect(authorNames()).toEqual([]);
  });
});
