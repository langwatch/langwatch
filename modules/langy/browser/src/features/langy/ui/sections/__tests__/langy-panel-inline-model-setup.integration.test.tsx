/**
 * @vitest-environment jsdom
 * Spec: specs/langy/langy-inline-model-setup.feature — the panel's
 * `langyNeedsModel` gate over `api.modelProvider.getResolvedDefault`.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { httpLink } from "@trpc/client";
import { type ReactNode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { langyApi, type RouterOutputs } from "../../../../../behavior/langy-api.ts";
import { GUIDED_MODEL_PROMPT_LINE } from "../panel/langy-panel-guided-model-prompt.tsx";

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

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}

const sendMessage = vi.hoisted(() => vi.fn());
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

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    currentDrawer: undefined,
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    goBack: vi.fn(),
  }),
}));

const tour = vi.hoisted(() => ({
  running: false,
  replay: () => undefined,
  putOff: vi.fn<(input: { organizationId: string }) => void>(),
}));
vi.mock("../../../behavior/use-guided-tour.ts", () => ({
  useGuidedTour: () => ({
    useRunning: () => tour.running,
    useReplay: () => tour.replay,
    usePutOffModelPrompt: () => tour.putOff,
  }),
}));

vi.mock("../../elements/langy-model-pill.tsx", () => ({
  LangyModelPill: () => <div data-testid="model-pill" />,
}));

// The credential form, at its module boundary: the panel's REAL branch
// (langyNeedsModel ? the inline setup : the empty state) and the real
// onComplete -> refetch wiring are what this file drives; the form itself is
// tested where it lives, and dragging its whole hook tree into jsdom would
// test the model-provider feature instead.
vi.mock("../../../../../behavior/lent-edit-model-provider-form.tsx", () => ({
  LentEditModelProviderForm: ({
    onSaved,
    providerKey,
    embedded,
  }: {
    onSaved?: () => void;
    providerKey: string;
    embedded?: boolean;
  }) => (
    <div
      data-testid="edit-model-provider-form"
      data-provider={providerKey}
      data-embedded={String(Boolean(embedded))}
    >
      <label>
        Provider API Key
        <input aria-label="Provider API Key" />
      </label>
      <button type="button" onClick={() => onSaved?.()}>
        Save and continue
      </button>
    </div>
  ),
}));

type ResolvedDefault = {
  data: { model: string | null } | undefined;
  isLoading: boolean;
  isError: boolean;
};

/**
 * Drives the gate query the inline model-setup branch reads. Setting `current`
 * notifies subscribers, as a real query does, so the compiled panel re-reads.
 */
const resolvedDefaultRef = vi.hoisted(() => {
  let value: ResolvedDefault = { data: undefined, isLoading: false, isError: false };
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    get current(): ResolvedDefault {
      return value;
    },
    set current(next: ResolvedDefault) {
      value = next;
      version += 1;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => version,
  };
});

/**
 * Saving writes the provider key and the project default; the next
 * resolve returns it. The spy mirrors that so "save unblocks Langy" can
 * move between the two states without remounting - no page reload.
 */
const refetchResolvedDefault = vi.fn(() => {
  void queryClient.invalidateQueries();
  resolvedDefaultRef.current = { data: { model: "gpt-5-mini" }, isLoading: false, isError: false };
  return Promise.resolve({ data: resolvedDefaultRef.current.data });
});

vi.mock("../../../../../behavior/langy-api.ts", async (importOriginal) => {
  const { createTrpcUtils, idleQuery, withFallback } =
    await import("../../../__tests__/support/langy-api-mock.ts");

  const original = await importOriginal<{ langyApi: typeof langyApi }>();
  const trpcUtils = createTrpcUtils();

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
        useQuery: () => ({ data: { modelsAllowed: null }, isLoading: false, isError: false }),
      },
      messages: {
        useQuery: () => ({ data: undefined, isLoading: false, isFetching: false, isError: false }),
      },
      stopTurn: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
      onConversationUpdate: { useSubscription: () => undefined },
    }),
    useUtils: () => trpcUtils,
    useContext: () => trpcUtils,
    modelProvider: {
      getResolvedDefault: {
        useQuery: () => {
          "use no memo";
          useSyncExternalStore(resolvedDefaultRef.subscribe, resolvedDefaultRef.snapshot);
          return {
            data: resolvedDefaultRef.current.data,
            isLoading: resolvedDefaultRef.current.isLoading,
            // Mirrors react-query's own relationship between the three fields:
            // an errored query also reports isLoading false with data
            // undefined, so the panel gates on isSuccess rather than !isLoading.
            isSuccess: !resolvedDefaultRef.current.isLoading && !resolvedDefaultRef.current.isError,
            isError: resolvedDefaultRef.current.isError,
            refetch: refetchResolvedDefault,
          };
        },
      },
      listAllForProjectForFrontend: original.langyApi.modelProvider.listAllForProjectForFrontend,
      setRoleAssignmentForScope: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
      setFeatureOverrideForScope: {
        useMutation: () => ({ mutateAsync: () => Promise.resolve() }),
      },
    },
    virtualKeys: { list: { useQuery: () => ({ data: undefined, isLoading: false }) } },
    github: {
      getConnectionStatus: {
        useQuery: () => ({ data: undefined, isLoading: false, isError: true }),
      },
      disconnect: { useMutation: () => ({ mutate: () => undefined, isPending: false }) },
    },
  };

  return { api: withFallback(explicitApi), langyApi: original.langyApi };
});

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { LangyProvider } from "../../../../tools/ui/sections/langy-page-context.tsx";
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

type ProviderRow = RouterOutputs["modelProvider"]["listAllForProjectForFrontend"][number];
const listProviders = vi.fn<() => Promise<ProviderRow[]>>();
const client = langyApi.createClient({
  links: [
    httpLink({
      url: "http://localhost/trpc",
      fetch: async (url) => {
        if (
          typeof url !== "string" ||
          new URL(url).pathname !== "/trpc/modelProvider.listAllForProjectForFrontend"
        ) {
          throw new Error("Unexpected provider query");
        }
        return Response.json({ result: { data: await listProviders() } });
      },
    }),
  ],
});
let queryClient: QueryClient;

function providerRow(enabled: boolean) {
  return { ...createApiFixture<ProviderRow>({ provider: "openai", enabled }) };
}

const Wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <langyApi.Provider client={client} queryClient={queryClient}>
      <DesignSystemProvider forcedTheme="light">
        <LangyHostProvider value={new FakeLangyHost()}>
          <LangyProvider>{children}</LangyProvider>
        </LangyHostProvider>
      </DesignSystemProvider>
    </langyApi.Provider>
  </QueryClientProvider>
);

function renderPanel() {
  return render(<LangySidecar />, { wrapper: Wrapper });
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  listProviders.mockReset().mockResolvedValue([providerRow(true)]);
  resolvedDefaultRef.current = { data: undefined, isLoading: false, isError: false };
  refetchResolvedDefault.mockClear();
  sendMessage.mockClear();
  tour.running = false;
  tour.putOff.mockClear();
  useLangyStore.setState({
    isOpen: true,
    panelMode: "floating",
    pendingPrompt: null,
    pendingKickoff: null,
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("given a project with no model provider configured", () => {
  describe("when the user opens the Langy panel", () => {
    /** @scenario "Langy shows an inline model setup when no model is configured" */
    it("shows the add-a-provider prompt with a key field instead of the empty state", async () => {
      resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };

      renderPanel();

      expect(await screen.findByText("Langy needs a model to get started")).toBeInTheDocument();

      // A provider to choose and a key to paste, both in the panel.
      expect(
        screen.getByRole("button", { name: "Codex (OpenAI account), Recommended" }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Provider API Key")).toBeInTheDocument();

      // It replaces the ordinary empty state rather than sitting beside it.
      expect(screen.queryByText(/Just type away/)).not.toBeInTheDocument();
    });
  });
});

describe("given the Langy panel is showing the inline model setup", () => {
  describe("when it first renders", () => {
    /** @scenario "The inline setup offers provider marks with Codex first and recommended" */
    it("shows the provider marks in order with Codex first, badged and selected", async () => {
      resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };
      renderPanel();
      await screen.findByText("Langy needs a model to get started");

      expect(
        screen.getByText(
          "Langy uses this model to chat with you and help you work across the platform.",
        ),
      ).toBeInTheDocument();
      const cards = within(screen.getByRole("group", { name: "Model provider" })).getAllByRole(
        "button",
        { pressed: false },
      );
      const codex = screen.getByRole("button", { name: "Codex (OpenAI account), Recommended" });
      expect(codex).toHaveAttribute("aria-pressed", "true");
      expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
        "OpenAI",
        "Anthropic",
        "Google Gemini",
        "Azure OpenAI",
        "AWS Bedrock",
        "DeepSeek",
        "Groq",
        "Grok (xAI)",
        "Google Vertex AI",
        "Cerebras",
        "Custom, OpenAI-compatible",
      ]);
      const form = screen.getByTestId("edit-model-provider-form");
      expect(form).toHaveAttribute("data-provider", "openai_codex");
      expect(form).toHaveAttribute("data-embedded", "true");
    });
  });

  describe("when the user picks OpenAI", () => {
    /** @scenario "The inline setup offers provider marks with Codex first and recommended" */
    it("selects it and hands its key to the embedded form", async () => {
      resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };
      renderPanel();
      await screen.findByText("Langy needs a model to get started");

      await userEvent.setup().click(screen.getByRole("button", { name: "OpenAI" }));

      expect(screen.getByRole("button", { name: "OpenAI" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(screen.getByTestId("edit-model-provider-form")).toHaveAttribute(
        "data-provider",
        "openai",
      );
    });
  });
});

describe("given a project with no model and a question handed to Langy from a page", () => {
  describe("when the panel opens with that question queued", () => {
    /** @scenario "A question handed to Langy waits for a model instead of failing" */
    it("holds the question behind the setup prompt and sends it once a model resolves", async () => {
      resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };
      renderPanel();
      act(() => {
        useLangyStore.getState().askLangy("Set up my first evaluator");
      });

      expect(await screen.findByText("Langy needs a model to get started")).toBeInTheDocument();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(useLangyStore.getState().pendingPrompt).toBe("Set up my first evaluator");
      expect(screen.getByText("Set up my first evaluator")).toBeInTheDocument();
      expect(screen.getByText("Langy sends this once a model is set up.")).toBeInTheDocument();

      act(() => {
        resolvedDefaultRef.current = {
          data: { model: "gpt-5-mini" },
          isLoading: false,
          isError: false,
        };
      });

      await waitFor(() => {
        expect(sendMessage).toHaveBeenCalledTimes(1);
      });
      expect(JSON.stringify(sendMessage.mock.calls[0]?.[0])).toContain("Set up my first evaluator");
      expect(useLangyStore.getState().pendingPrompt).toBeNull();
    });
  });
});

describe("given the Langy panel is showing the inline model setup", () => {
  describe("when the user saves a valid key and a default chat model", () => {
    /** @scenario "Saving a key and default model from Langy unblocks the assistant" */
    it("re-resolves the model in place and drops the setup prompt without a page reload", async () => {
      const user = userEvent.setup();
      resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };

      renderPanel();
      expect(await screen.findByText("Langy needs a model to get started")).toBeInTheDocument();

      await user.type(screen.getByLabelText("Provider API Key"), "sk-test-key");
      await user.click(screen.getByRole("button", { name: "Save and continue" }));

      expect(refetchResolvedDefault).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(screen.queryByText("Langy needs a model to get started")).not.toBeInTheDocument();
      });
      expect(await screen.findByText(/Just type away/)).toBeInTheDocument();
    });
  });
});

describe("given a project that already has a default model configured", () => {
  describe("when the user opens the Langy panel", () => {
    /** @scenario "Langy skips the setup prompt when a model already resolves" */
    it("renders the normal empty state and no model setup prompt", async () => {
      resolvedDefaultRef.current = {
        data: { model: "gpt-5-mini" },
        isLoading: false,
        isError: false,
      };

      renderPanel();

      expect(await screen.findByText(/Just type away/)).toBeInTheDocument();
      expect(screen.queryByText("Langy needs a model to get started")).not.toBeInTheDocument();
    });
  });
});

describe("given the project's model resolver fails to answer", () => {
  describe("when the user opens the Langy panel", () => {
    /** @scenario "A failed model lookup does not masquerade as a missing model" */
    it("does not show the setup prompt for what is really a failed lookup", async () => {
      resolvedDefaultRef.current = { data: undefined, isLoading: false, isError: true };

      renderPanel();

      // A positive anchor first: the ordinary empty state is what a failed
      // lookup must fall back to, not merely "the setup prompt is absent",
      // which would also hold for a panel that rendered nothing at all.
      expect(await screen.findByText(/Just type away/)).toBeInTheDocument();

      await waitFor(() => {
        expect(screen.queryByText("Langy needs a model to get started")).not.toBeInTheDocument();
      });
    });
  });
});

const KICKOFF_BRIEF = "Guided onboarding kickoff.\nPath: llmops";
const GUIDED_LINE = GUIDED_MODEL_PROMPT_LINE;

/** The tour has ended: the host queues the kickoff, which waits on a model. */
function queueKickoff() {
  act(() => {
    useLangyStore.getState().queueGuidedKickoff({
      brief: KICKOFF_BRIEF,
      parts: [
        {
          type: "guided-onboarding-kickoff",
          path: "llmops",
          paths: ["llmops"],
          orgName: "ACME",
          tourStatus: "completed",
        },
        { type: "text", text: KICKOFF_BRIEF },
      ],
      conversationId: null,
    });
  });
}

describe("given a guided onboarding whose provider step was skipped", () => {
  beforeEach(() => {
    resolvedDefaultRef.current = { data: { model: null }, isLoading: false, isError: false };
  });

  describe("when the panel renders while the tour plays", () => {
    /** @scenario "The model setup waits while the guided tour plays" */
    it("shows the running tour card and no model setup", async () => {
      tour.running = true;
      renderPanel();

      expect(await screen.findByText("Doing guided tour")).toBeInTheDocument();
      expect(screen.queryByText("Langy needs a model to get started")).not.toBeInTheDocument();
      expect(screen.queryByText(GUIDED_LINE)).not.toBeInTheDocument();
      expect(screen.queryByTestId("edit-model-provider-form")).not.toBeInTheDocument();
    });
  });

  describe("when the tour has ended and the kickoff waits to send", () => {
    /** @scenario "After the tour Langy asks for a model inline, below the tour card" */
    it("asks for a model in the conversation, below the tour card", async () => {
      renderPanel();
      queueKickoff();

      const prompt = await screen.findByTestId("langy-guided-model-prompt");
      const card = screen.getByTestId("guided-tour-card");
      expect(card.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(prompt).getByText(GUIDED_LINE)).toBeInTheDocument();
      expect(within(prompt).getByRole("button", { name: "Later" })).toBeInTheDocument();
      expect(within(prompt).getByTestId("edit-model-provider-form")).toBeInTheDocument();
      expect(screen.queryByText("Langy needs a model to get started")).not.toBeInTheDocument();
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe("when a default survives a disabled provider", () => {
    /** @scenario "A disabled provider holds the guided kickoff until reconnection" */
    it("keeps the kickoff until the provider is connected again", async () => {
      const current = { data: { model: "openai/gpt-5-mini" }, isLoading: false, isError: false };
      let release!: (rows: ProviderRow[]) => void;
      listProviders.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      resolvedDefaultRef.current = current;
      renderPanel();
      queueKickoff();
      expect(sendMessage).not.toHaveBeenCalled();

      await waitFor(() => expect(listProviders).toHaveBeenCalledOnce());
      expect(sendMessage).not.toHaveBeenCalled();
      release([providerRow(false)]);
      const prompt = await screen.findByTestId("langy-guided-model-prompt");
      expect(sendMessage).not.toHaveBeenCalled();
      await userEvent
        .setup()
        .click(within(prompt).getByRole("button", { name: "Save and continue" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(useLangyStore.getState().pendingKickoff).toBeNull();
    });
  });

  describe("when the user connects a provider from the prompt", () => {
    /** @scenario "Connecting a provider from the guided prompt sends the kickoff" */
    it("drops the prompt and sends the kickoff once", async () => {
      const user = userEvent.setup();
      renderPanel();
      queueKickoff();
      const prompt = await screen.findByTestId("langy-guided-model-prompt");

      await user.click(within(prompt).getByRole("button", { name: "Save and continue" }));

      expect(refetchResolvedDefault).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(sendMessage.mock.calls[0]?.[0])).toContain("guided-onboarding-kickoff");
      expect(screen.queryByTestId("langy-guided-model-prompt")).not.toBeInTheDocument();
      expect(useLangyStore.getState().pendingKickoff).toBeNull();
    });
  });

  describe("when the user presses Later", () => {
    /** @scenario "Later puts the guided model prompt away for good" */
    it("records it on the organization, drops the kickoff unsent and closes the panel", async () => {
      const user = userEvent.setup();
      renderPanel();
      queueKickoff();
      const prompt = await screen.findByTestId("langy-guided-model-prompt");

      await user.click(within(prompt).getByRole("button", { name: "Later" }));

      expect(tour.putOff).toHaveBeenCalledWith({ organizationId: "org-1" });
      expect(useLangyStore.getState().pendingKickoff).toBeNull();
      expect(useLangyStore.getState().isOpen).toBe(false);
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });
});
