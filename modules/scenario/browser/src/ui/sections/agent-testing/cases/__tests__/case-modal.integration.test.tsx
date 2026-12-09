/**
 * @vitest-environment jsdom
 * The Agent Testing scenario dialog: fields, footer, chip drawers, Save/Run.
 * @see specs/features/agent-testing/cases-table.feature
 * @see specs/features/agents/voice-agents-v1.feature
 * @see specs/scenarios/scenario-run-parameters.feature
 * @see modules/scenario/specs/red-team-scenario.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { Temporal } from "@langwatch/time";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentTestingCaseEditorDrawer } from "../agent-testing-case-editor-drawer.tsx";
import { AgentTestingCaseEditor } from "../agent-testing-case-editor.tsx";
import { NO_RUN_YET_HINT } from "../case-recent-runs-button.tsx";

const mockCreate = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const mockGetById = vi.hoisted(() => vi.fn());
const mockAgentsGetAll = vi.hoisted(() => vi.fn());
const mockTestSuitesGetAll = vi.hoisted(() => vi.fn());
const mockListVersions = vi.hoisted(() => vi.fn());
const mockOpenDrawer = vi.hoisted(() => vi.fn());
const mockLastResults = vi.hoisted(() => vi.fn());

const emptyQuery = vi.hoisted(() => () => ({
  data: undefined,
  isLoading: false,
}));

const onSuccessOf = vi.hoisted(
  () =>
    (mutate: (...args: unknown[]) => void) =>
    ({ onSuccess }: { onSuccess?: (saved: unknown) => void } = {}) => ({
      mutate: (input: unknown) => {
        mutate(input);
        onSuccess?.({
          id: "case_saved",
          name: "Angry customer",
          version: 5,
        });
      },
      isPending: false,
    }),
);

// The judge picker asks the judge preview flag; off in this suite.
vi.mock("@langwatch/feature-flag-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));
vi.mock("../../../../../behavior/scenario-api.ts", () => ({
  api: {
    useUtils: () => ({
      suites: {
        testSuites: { getAll: { invalidate: vi.fn() } },
        getById: { invalidate: vi.fn() },
      },
    }),
    suites: {
      testSuites: { getAll: { useQuery: mockTestSuitesGetAll } },
      getAll: { useQuery: emptyQuery },
      getSummaries: { useQuery: emptyQuery },
      update: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      run: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      runPlan: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    agents: { getAll: { useQuery: mockAgentsGetAll } },
    modelProvider: {
      listAllForProjectForFrontend: { useQuery: emptyQuery },
      getResolvedDefault: { useQuery: emptyQuery },
    },
  },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({
      suites: {
        testSuites: { getAll: { invalidate: vi.fn() } },
        getById: { invalidate: vi.fn() },
      },
    }),
    evaluators: {
      getAll: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    useUtils: () => ({
      suites: {
        testSuites: { getAll: { invalidate: vi.fn() } },
        getById: { invalidate: vi.fn() },
      },
    }),
    prompts: { getAllPromptsForProject: { useQuery: () => ({ data: [] }) } },
  },
}));

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    useUtils: () => ({
      scenarios: {
        getAll: { invalidate: vi.fn() },
        getById: { invalidate: vi.fn(), setData: vi.fn() },
        getBatchRunData: { fetch: vi.fn(async () => ({ runs: [] })) },
      },
    }),
    scenarios: {
      // The run dialog reads the configurations its scope already ran with.
      getRunConfigurations: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
      getAll: { useQuery: emptyQuery },
      getById: { useQuery: mockGetById },
      getLastResultSummaries: { useQuery: mockLastResults },
      // The recent runs of the scenario are read only once the list is opened.
      getSuiteRunData: {
        useQuery: () => ({
          data: { runs: [], scenarioSetIds: {} },
          isLoading: false,
        }),
      },
      listVersions: { useQuery: mockListVersions },
      getVersion: { useQuery: emptyQuery },
      restoreVersion: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      create: { useMutation: onSuccessOf(mockCreate) },
      update: { useMutation: onSuccessOf(mockUpdate) },
    },
  },
}));

vi.mock("../../../use-run-scenario.ts", () => ({
  useRunScenario: () => ({ runScenario: vi.fn(), isRunning: false }),
}));

vi.mock("../../../../../behavior/use-model-providers-settings.ts", () => ({
  useModelProvidersSettings: () => ({ hasEnabledProviders: true }),
}));

vi.mock("../../../../../behavior/use-can.ts", () => ({
  useCan: () => ({ can: () => true, isLoading: false, permissions: [] }),
}));

const mockDrawerParams = vi.hoisted(() => ({
  current: {} as Record<string, string>,
}));
const mockDrawerOpenFor = vi.hoisted(() => ({ current: "" }));
const drawerListeners = vi.hoisted(() => new Set<() => void>());
const flowCallbacksStore = vi.hoisted(() => ({}) as Record<string, Record<string, unknown>>);

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => {
    // The address names the open drawer, so closing it moves every reader.
    const openFor = useSyncExternalStore(
      (listener) => {
        drawerListeners.add(listener);
        return () => void drawerListeners.delete(listener);
      },
      () => mockDrawerOpenFor.current,
    );
    return {
      openDrawer: mockOpenDrawer,
      closeDrawer: () => {
        mockDrawerOpenFor.current = "";
        drawerListeners.forEach((listener) => listener());
      },
      drawerOpen: (drawer: string) => drawer === openFor,
      setFlowCallbacks: (drawer: string, callbacks: Record<string, unknown>) => {
        flowCallbacksStore[drawer] = callbacks;
      },
    };
  },
  useDrawerParams: () => mockDrawerParams.current,
  getFlowCallbacks: (drawer: string) => flowCallbacksStore[drawer],
  setFlowCallbacks: (drawer: string, callbacks: Record<string, unknown>) => {
    flowCallbacksStore[drawer] = callbacks;
  },
  getComplexProps: () => ({}),
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj_1", slug: "test-project" },
    organization: { id: "org_1" },
    projectId: "proj_1",
  }),
}));

// The caller-voice block is flag-gated (release_voice_agents_enabled).
// Default on, so its own behavior tests are unaffected by the gate.
let mockVoiceAgentsEnabled = true;
vi.mock("../../../../../behavior/use-voice-agents-enabled.ts", () => ({
  useVoiceAgentsEnabled: () => mockVoiceAgentsEnabled,
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({
    query: { project: "test-project" },
    asPath: "/test-project/agent-testing",
    push: vi.fn(),
    isReady: true,
  }),
}));

// usePeriodSelector reads through the workflows package's own host
// abstraction (WorkflowHostProvider); the recent-runs button only needs a
// stable window, not a real host, so the hook is stubbed directly.
vi.mock("../../../../../behavior/analytics/use-period-selector.ts", async (importOriginal) => {
  const mod = await importOriginal<object>();
  return {
    ...mod,
    usePeriodSelector: () => ({
      period: {
        startDate: Temporal.Instant.from("2026-07-01T00:00:00Z"),
        endDate: Temporal.Instant.from("2026-07-08T00:00:00Z"),
      },
      mode: "relative" as const,
      setPeriod: vi.fn(),
      setRelativePeriod: vi.fn(),
    }),
  };
});

const REFUNDS = { id: "suite_refunds", name: "Refunds", slug: "refunds" };

function storedCase(overrides: Record<string, unknown> = {}) {
  return {
    id: "case_1",
    name: "Double charge",
    situation: "The customer was charged twice.",
    criteria: ["Refunds the second charge"],
    labels: [],
    parameters: null,
    testSuiteId: REFUNDS.id,
    simulatorModel: null,
    judgeModel: null,
    maxTurns: null,
    minTurns: null,
    version: 4,
    ...overrides,
  };
}

function openDrawerAs(params: { scenarioId?: string; testSuiteId?: string; showHistory?: string }) {
  mockDrawerParams.current = { ...params } as Record<string, string>;
  mockDrawerOpenFor.current = "agentTestingCaseEditor";
}

describe("the scenario dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVoiceAgentsEnabled = true;
    mockDrawerParams.current = {};
    mockDrawerOpenFor.current = "";
    mockTestSuitesGetAll.mockReturnValue({ data: [REFUNDS], isLoading: false });
    mockGetById.mockReturnValue({
      data: undefined,
      isLoading: false,
      refetch: vi.fn(),
    });
    mockLastResults.mockReturnValue({ data: [], isLoading: false });
    mockAgentsGetAll.mockReturnValue({ data: [] });
  });

  afterEach(cleanup);

  const openNew = () => {
    openDrawerAs({ testSuiteId: REFUNDS.id });
    renderWithDesignSystem(
      <>
        <AgentTestingCaseEditor />
        <AgentTestingCaseEditorDrawer />
      </>,
    );
  };

  describe("when a new scenario is written", () => {
    /** @scenario "New scenario opens the scenario dialog straight away" */
    it("opens on the form itself, with no model-writing step first", async () => {
      openNew();

      const dialog = await screen.findByTestId("case-modal");
      expect(await screen.findByText("New scenario")).toBeInTheDocument();
      expect(screen.getByLabelText("Title")).toBeInTheDocument();
      expect(screen.getByLabelText("Test suite")).toBeInTheDocument();
      expect(screen.getByLabelText("Situation")).toBeInTheDocument();
      expect(screen.getByLabelText("Criteria")).toBeInTheDocument();
      expect(dialog.textContent).not.toMatch(/with AI|Langy/i);
    });

    /** @scenario "A block a chip opens reads under the criteria, not at the foot of the body" */
    it("reads a block under the criteria and leaves only the chips at the foot", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      await user.click(screen.getByTestId("customize-chip-case-turns"));

      const criteria = screen.getByLabelText("Criteria");
      const block = await screen.findByTestId("case-turns-block");
      const chips = screen.getByTestId("customize-case-chips");

      // The block belongs to the scenario, so it reads where the reader was
      // looking, and the chip row is what stays at the foot of the body.
      expect(
        criteria.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(block.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // Only the chip row is held at the foot. While the block shared that
      // wrapper it was pushed down with the chips, which left the hole under a
      // short scenario.
      const pinnedToTheFoot = chips.parentElement;
      expect(pinnedToTheFoot).not.toBeNull();
      expect(pinnedToTheFoot!.contains(block)).toBe(false);
    });

    /** @scenario "Two open blocks read in the order their chips sit in" */
    it("orders two open blocks the way their chips are ordered", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      await user.click(screen.getByTestId("customize-chip-case-parameters"));
      await user.click(screen.getByTestId("customize-chip-case-models"));

      const parameters = await screen.findByTestId("case-parameters-block");
      const models = await screen.findByTestId("case-models-block");

      expect(
        parameters.compareDocumentPosition(models) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    /** @scenario "The situation and the criteria grow with what is written in them" */
    it("lets the situation and the criteria grow, and caps them at three times their height", async () => {
      openNew();
      await screen.findByTestId("case-modal");

      // Growing is the browser's job once the field asks for it, so what the
      // dialog owns is the ask and the two heights: the height the field opens
      // at, which a grown field would otherwise shrink under while it is empty,
      // and the height it stops growing at.
      for (const label of ["Situation", "Criteria"]) {
        const field = screen.getByLabelText(label);
        const style = window.getComputedStyle(field);

        expect(field).toHaveAttribute("rows");
        expect(style.resize).toBe("none");

        const opensAt = Number.parseFloat(style.minHeight);
        const stopsAt = Number.parseFloat(style.maxHeight);
        expect(opensAt).toBeGreaterThan(0);
        expect(stopsAt).toBeCloseTo(opensAt * 3, 0);
      }
    });

    /** @scenario "The scenario dialog footer holds the labels, Save and Save and Run" */
    it("holds the labels on the left and the two save buttons on the right", async () => {
      openNew();
      await screen.findByTestId("case-modal");

      expect(screen.getByText("Labels")).toBeInTheDocument();
      expect(screen.getByTestId("case-modal-save")).toHaveTextContent("Save");
      expect(screen.getByTestId("case-modal-save-and-run")).toHaveTextContent("Save & Run");
    });

    /** @scenario "The parameters, the turn limits and the models wait behind chips" */
    it("keeps the parameters, the turn limits and the models behind chips", async () => {
      openNew();
      await screen.findByTestId("case-modal");

      expect(screen.queryByLabelText("Parameters")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Max turns")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Min turns")).not.toBeInTheDocument();
      expect(screen.queryByTestId("case-models-block")).not.toBeInTheDocument();

      const chips = screen.getByTestId("customize-case-chips");
      expect(chips).toHaveTextContent("Customize scenario");
      expect(within(chips).getByTestId("customize-chip-case-parameters")).toHaveTextContent(
        "Add parameters",
      );
      expect(within(chips).getByTestId("customize-chip-case-turns")).toHaveTextContent(
        "Define min and max turns",
      );
      expect(within(chips).getByTestId("customize-chip-case-models")).toHaveTextContent(
        "Override models",
      );
    });

    /** @scenario "A chip opens its block and the block can be removed again" */
    it("opens the turn fields on the chip and takes them away again", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      await user.click(screen.getByTestId("customize-chip-case-turns"));

      expect(await screen.findByLabelText("Max turns")).toBeVisible();
      expect(screen.getByLabelText("Min turns")).toBeVisible();
      expect(screen.queryByTestId("customize-chip-case-turns")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Remove the turn limits" }));

      await waitFor(() => expect(screen.queryByLabelText("Max turns")).not.toBeInTheDocument());
      expect(screen.getByTestId("customize-chip-case-turns")).toBeInTheDocument();
    });

    it("names what a save is missing, focuses the first gap and sends nothing", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      expect(screen.getByTestId("case-modal-save")).toBeEnabled();
      await user.click(screen.getByTestId("case-modal-save"));

      expect(await screen.findByText("A scenario needs a title.")).toBeInTheDocument();
      expect(screen.getByText("A scenario needs at least one criterion.")).toBeInTheDocument();
      expect(screen.getByLabelText("Title")).toHaveFocus();
      expect(mockCreate).not.toHaveBeenCalled();

      await user.type(screen.getByLabelText("Title"), "Angry customer");
      expect(screen.queryByText("A scenario needs a title.")).not.toBeInTheDocument();
      await user.click(screen.getByTestId("case-modal-save-and-run"));
      expect(screen.getByLabelText("Criteria")).toHaveFocus();
      expect(mockCreate).not.toHaveBeenCalled();
    });

    /** @scenario "Save and Run saves the scenario and then asks what to run it against" */
    it("saves first, then opens the run dialog for what it saved", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      await user.type(screen.getByLabelText("Title"), "Angry customer");
      await user.type(screen.getByLabelText("Criteria"), "Keeps a calm tone");
      await user.click(screen.getByTestId("case-modal-save-and-run"));

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Angry customer",
          criteria: ["Keeps a calm tone"],
          testSuiteId: REFUNDS.id,
        }),
      );
      await waitFor(() => expect(screen.getByTestId("run-case-dialog")).toBeInTheDocument());
    });
  });

  describe("when a stored scenario is edited", () => {
    /** @scenario "Editing a scenario opens the blocks it already uses" */
    it("opens the blocks the stored scenario already carries", async () => {
      mockGetById.mockReturnValue({
        data: storedCase({
          parameters: [{ name: "customer_plan", defaultValue: "free" }],
          judgeModel: "openai/gpt-5-mini",
        }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      expect(await screen.findByTestId("case-parameter-name-0")).toHaveValue("customer_plan");
      expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("free");
      expect(screen.getByTestId("case-models-block")).toBeInTheDocument();
      // Nothing the scenario does not use is opened: the turns stay on their chip.
      expect(screen.queryByLabelText("Max turns")).not.toBeInTheDocument();
      expect(screen.getByTestId("customize-chip-case-turns")).toBeInTheDocument();
    });

    /** @scenario "The case editor offers the parameters the agents declare" */
    it("offers the parameters the agents of the project declare", async () => {
      const user = userEvent.setup();
      mockAgentsGetAll.mockReturnValue({
        data: [
          {
            id: "agent_connected",
            name: "support-agent",
            type: "connected",
            config: {},
            environment: "production",
            owner: null,
            parameters: [
              {
                name: "model",
                type: "string",
                options: ["gpt-5-mini", "gpt-5"],
                defaultValue: "gpt-5-mini",
              },
            ],
          },
        ],
      });
      mockGetById.mockReturnValue({
        data: storedCase({
          parameters: [{ name: "customer_plan", defaultValue: "free" }],
        }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      await user.click(await screen.findByTestId("case-parameters-add-parameter"));
      const name = screen.getByTestId("case-parameter-name-1");
      await user.click(name);
      await user.type(name, "mo");
      const list = await screen.findByTestId("case-parameter-name-1-suggestions");
      expect(within(list).getByTestId("parameter-suggestion-key-model")).toHaveTextContent(
        "support-agent · production",
      );

      await user.keyboard("{Enter}");
      expect(name).toHaveValue("model");
      await user.click(screen.getByTestId("case-parameter-value-1"));
      expect(
        within(await screen.findByTestId("case-parameter-value-1-suggestions"))
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["gpt-5-mini", "gpt-5"]);
    });

    /** @scenario "The editor turns the recent runs off on a scenario that never ran" */
    it("turns the recent runs off, and says why, on a scenario that never ran", async () => {
      const user = userEvent.setup();
      mockGetById.mockReturnValue({
        data: storedCase(),
        isLoading: false,
        refetch: vi.fn(),
      });
      mockLastResults.mockReturnValue({ data: [], isLoading: false });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      const trigger = await screen.findByTestId("recent-runs-trigger");
      expect(trigger).toBeDisabled();

      // A disabled button dispatches no pointer event, so the reason is
      // carried by the span around it.
      await user.hover(trigger.parentElement!);
      expect(await screen.findByText(NO_RUN_YET_HINT)).toBeInTheDocument();
    });

    /** @scenario "The editor offers a recent run of the scenario it is open on" */
    it("offers the recent runs of that scenario beside its version", async () => {
      const user = userEvent.setup();
      mockGetById.mockReturnValue({
        data: storedCase(),
        isLoading: false,
        refetch: vi.fn(),
      });
      mockLastResults.mockReturnValue({
        data: [{ scenarioId: "case_1", batchRunId: "batch_1" }],
        isLoading: false,
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      const trigger = await screen.findByTestId("recent-runs-trigger");
      expect(trigger).not.toBeDisabled();
      // It sits beside the version, which is the other thing the header says
      // about the scenario being edited.
      expect(
        trigger.parentElement?.parentElement?.querySelector("[data-testid='case-modal-history']"),
      ).not.toBeNull();

      await user.click(trigger);
      expect(await screen.findByTestId("recent-runs-list")).toBeInTheDocument();
    });

    /** @scenario "Editing a scenario names its version and opens the history" */
    /** @scenario "History opens a popover listing the versions newest first" */
    it("names the version in the header and opens the history beside it", async () => {
      const user = userEvent.setup();
      mockGetById.mockReturnValue({
        data: storedCase(),
        isLoading: false,
        refetch: vi.fn(),
      });
      mockListVersions.mockReturnValue({
        data: {
          versions: [
            {
              version: 4,
              createdAt: new Date().toISOString(),
              changedFields: ["name"],
              author: { name: "Lena Fischer" },
            },
          ],
        },
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      expect(await screen.findByText("Edit scenario")).toBeInTheDocument();
      const history = screen.getByTestId("case-modal-history");
      expect(history).toHaveTextContent("v4 · History");

      await user.click(history);

      // The history reads in place, and the scenario dialog stays open under it.
      expect(await screen.findByTestId("scenario-version-history")).toBeInTheDocument();
      expect(screen.getByTestId("version-row-4")).toBeInTheDocument();
      expect(screen.getByTestId("case-modal")).toBeInTheDocument();
      expect(mockOpenDrawer).not.toHaveBeenCalled();
    });
  });

  describe("given a scenario saved with a judge trace wait", () => {
    const openStored = () => {
      mockGetById.mockReturnValue({
        data: storedCase({ traceQuietPeriodMs: null, traceWaitTimeoutMs: 45_000 }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );
    };

    /** @scenario "The judge settings show the trace wait inputs in seconds" */
    it("opens the models block with the advanced judge settings in seconds", async () => {
      openStored();

      const wait = (await screen.findByLabelText("Max trace wait")) as HTMLInputElement;
      expect(wait.value).toBe("45");
      const quiet = screen.getByLabelText("Quiet period") as HTMLInputElement;
      expect(quiet.value).toBe("");
      expect(quiet.placeholder).toBe("7");
    });

    describe("when the quiet period is set to 10 seconds and saved", () => {
      it("sends both settings in milliseconds", async () => {
        const user = userEvent.setup();
        openStored();

        await user.type(await screen.findByLabelText("Quiet period"), "10");
        await user.click(screen.getByTestId("case-modal-save"));

        expect(mockUpdate).toHaveBeenCalledWith(
          expect.objectContaining({ traceQuietPeriodMs: 10_000, traceWaitTimeoutMs: 45_000 }),
        );
      });
    });

    describe("when the max trace wait is out of range", () => {
      it("refuses the save and says why under the input", async () => {
        const user = userEvent.setup();
        openStored();

        const wait = await screen.findByLabelText("Max trace wait");
        await user.clear(wait);
        await user.type(wait, "301");
        await user.click(screen.getByTestId("case-modal-save"));

        expect(mockUpdate).not.toHaveBeenCalled();
        expect(
          screen.getByText("Max trace wait must be between 1 and 300 seconds"),
        ).toBeInTheDocument();
      });
    });
  });

  describe("given the caller voice block", () => {
    /** @scenario The caller voice is also offered in the Agent Testing scenario editor */
    it("offers a Caller voice chip alongside parameters, turns and models", async () => {
      openNew();
      await screen.findByTestId("case-modal");

      const chips = screen.getByTestId("customize-case-chips");
      expect(within(chips).getByTestId("customize-chip-case-caller-voice")).toHaveTextContent(
        "Caller voice",
      );
    });

    describe("given the release_voice_agents_enabled flag is off", () => {
      /** @scenario "The Caller voice chip is hidden while the project's flag is off" */
      it("does not offer the Caller voice chip", async () => {
        mockVoiceAgentsEnabled = false;
        openNew();
        await screen.findByTestId("case-modal");

        const chips = screen.getByTestId("customize-case-chips");
        expect(
          within(chips).queryByTestId("customize-chip-case-caller-voice"),
        ).not.toBeInTheDocument();
      });
    });

    /** @scenario The caller voice is also offered in the Agent Testing scenario editor */
    it("opens the Voice picker, the Interrupts slider and Effects on the chip", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");

      await user.click(screen.getByTestId("customize-chip-case-caller-voice"));

      const block = await screen.findByTestId("case-caller-voice-block");
      expect(within(block).getByText("Voice")).toBeInTheDocument();
      expect(within(block).getByLabelText("Interrupts")).toBeInTheDocument();
      expect(within(block).getByLabelText("Effects")).toBeInTheDocument();
      expect(screen.queryByTestId("customize-chip-case-caller-voice")).not.toBeInTheDocument();
    });

    /** @scenario The caller voice is also offered in the Agent Testing scenario editor */
    it("opens with the saved caller voice values on a stored scenario", async () => {
      mockGetById.mockReturnValue({
        data: storedCase({
          callerVoice: {
            voiceModel: "openai/nova",
            interruptProbability: 0.2,
            effects: "phone_line",
          },
        }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      const block = await screen.findByTestId("case-caller-voice-block");
      expect(within(block).getByText("Interrupts: 20%")).toBeInTheDocument();
      expect(within(block).getByLabelText("Effects")).toHaveValue("phone_line");
      expect(screen.queryByTestId("customize-chip-case-caller-voice")).not.toBeInTheDocument();
    });

    /** @scenario The caller voice is also offered in the Agent Testing scenario editor */
    it("clears the draft's caller voice back to the project default on remove", async () => {
      const user = userEvent.setup();
      mockGetById.mockReturnValue({
        data: storedCase({
          callerVoice: {
            voiceModel: "openai/nova",
            interruptProbability: 0.2,
            effects: "phone_line",
          },
        }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );

      await screen.findByTestId("case-caller-voice-block");
      await user.click(screen.getByRole("button", { name: "Remove the caller voice" }));

      await waitFor(() =>
        expect(screen.queryByTestId("case-caller-voice-block")).not.toBeInTheDocument(),
      );
      expect(screen.getByTestId("customize-chip-case-caller-voice")).toBeInTheDocument();

      await user.click(screen.getByTestId("case-modal-save"));
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          callerVoice: {
            voiceModel: null,
            interruptProbability: 0,
            effects: "none",
          },
        }),
      );
    });
  });

  describe("given the suite declares fields", () => {
    const CASE_LOOKUPS = {
      id: "suite_lookups",
      name: "Case lookups",
      slug: "case-lookups",
      fields: [
        { identifier: "golden_sql", type: "text" },
        { identifier: "attempts", type: "number" },
        { identifier: "strict", type: "boolean" },
      ],
    };

    beforeEach(() => {
      mockTestSuitesGetAll.mockReturnValue({
        data: [REFUNDS, CASE_LOOKUPS],
        isLoading: false,
      });
    });

    const openInLookups = () => {
      openDrawerAs({ testSuiteId: CASE_LOOKUPS.id });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );
    };

    describe("when the modal renders the suite's fields", () => {
      /** @scenario "The scenario editor asks for each suite field after the criteria" */
      it("asks for each field after the criteria, with the control its type takes", async () => {
        openInLookups();
        await screen.findByTestId("case-modal");

        const criteria = screen.getByLabelText("Criteria");
        const golden = screen.getByLabelText("golden_sql");
        expect(golden.tagName).toBe("TEXTAREA");
        expect(golden).toHaveAttribute("rows", "2");
        expect(window.getComputedStyle(golden).resize).toBe("none");
        expect(
          criteria.compareDocumentPosition(golden) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();

        const attempts = screen.getByLabelText("attempts");
        expect(attempts).toHaveAttribute("type", "number");

        expect(screen.getByTestId("case-field-strict-switch")).toHaveAttribute("type", "checkbox");
        const chips = screen.getByTestId("customize-case-chips");
        expect(
          attempts.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });
    });

    describe("when the case is saved", () => {
      let user: ReturnType<typeof userEvent.setup>;

      beforeEach(async () => {
        user = userEvent.setup();
        openInLookups();
        await screen.findByTestId("case-modal");
        await user.type(screen.getByLabelText("Title"), "Chargeback totals");
        await user.type(screen.getByLabelText("Criteria"), "Sums per quarter");
      });

      /** @scenario "The field values are saved with the scenario" */
      it("saves the values typed, each as its own type, and a blank one as no value", async () => {
        await user.type(screen.getByLabelText("golden_sql"), "SELECT 1");
        await user.type(screen.getByLabelText("attempts"), "3");
        await user.click(screen.getByTestId("case-field-strict-switch"));
        await user.click(screen.getByTestId("case-modal-save"));

        expect(mockCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            testSuiteId: CASE_LOOKUPS.id,
            fields: { golden_sql: "SELECT 1", attempts: 3, strict: true },
          }),
        );
      });

      /** @scenario "The field values are saved with the scenario" */
      it("saves no key for a field left blank", async () => {
        await user.click(screen.getByTestId("case-modal-save"));

        expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ fields: {} }));
      });
    });

    describe("when the case already carries field values", () => {
      /** @scenario "Editing a scenario shows the values it already carries" */
      /** @scenario "Values of fields the suite no longer declares are listed and can be removed" */
      it("shows the stored values, lists a value of a field the suite dropped, and drops it on remove", async () => {
        const user = userEvent.setup();
        mockGetById.mockReturnValue({
          data: storedCase({
            testSuiteId: CASE_LOOKUPS.id,
            fields: { golden_sql: "SELECT 1", legacy_note: "kept from before" },
          }),
          isLoading: false,
          refetch: vi.fn(),
        });
        openDrawerAs({ scenarioId: "case_1" });
        renderWithDesignSystem(
          <>
            <AgentTestingCaseEditor />
            <AgentTestingCaseEditorDrawer />
          </>,
        );

        expect(await screen.findByLabelText("golden_sql")).toHaveValue("SELECT 1");
        const strays = screen.getByTestId("case-stray-fields");
        expect(strays).toHaveTextContent("Not in this suite");
        expect(strays).toHaveTextContent("legacy_note");
        expect(strays).toHaveTextContent("kept from before");

        await user.click(within(strays).getByRole("button", { name: "Remove legacy_note" }));
        expect(screen.queryByTestId("case-stray-fields")).not.toBeInTheDocument();

        await user.click(screen.getByTestId("case-modal-save"));
        expect(mockUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            id: "case_1",
            fields: { golden_sql: "SELECT 1" },
          }),
        );
      });

      /** @scenario "A boolean field that is true shows the switch checked" */
      it("reads a boolean field stored as the word yes as checked", async () => {
        mockGetById.mockReturnValue({
          data: storedCase({
            testSuiteId: CASE_LOOKUPS.id,
            fields: { strict: "yes" },
          }),
          isLoading: false,
          refetch: vi.fn(),
        });
        openDrawerAs({ scenarioId: "case_1" });
        renderWithDesignSystem(
          <>
            <AgentTestingCaseEditor />
            <AgentTestingCaseEditorDrawer />
          </>,
        );

        expect(await screen.findByTestId("case-field-strict-switch")).toBeChecked();
      });
    });

    describe("when the suite selection changes", () => {
      /** @scenario "Moving a scenario to another suite asks for that suite's fields" */
      it("asks for the fields of the suite the scenario is moved to", async () => {
        const user = userEvent.setup();
        openNew();
        await screen.findByTestId("case-modal");
        expect(screen.queryByLabelText("golden_sql")).not.toBeInTheDocument();

        await user.selectOptions(screen.getByLabelText("Test suite"), CASE_LOOKUPS.id);

        expect(screen.getByLabelText("golden_sql")).toBeInTheDocument();
        expect(screen.getByLabelText("attempts")).toBeInTheDocument();
      });
    });
  });

  describe("given inline parameter declarations in the situation", () => {
    const openStored = (parameters: unknown) => {
      mockGetById.mockReturnValue({
        data: storedCase({ parameters }),
        isLoading: false,
        refetch: vi.fn(),
      });
      openDrawerAs({ scenarioId: "case_1" });
      renderWithDesignSystem(
        <>
          <AgentTestingCaseEditor />
          <AgentTestingCaseEditorDrawer />
        </>,
      );
    };

    /** Replaces the situation; braces are literal, which typing would read as keys. */
    const writeSituation = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
      const situation = await screen.findByLabelText("Situation");
      await user.clear(situation);
      await user.click(situation);
      await user.paste(text);
    };

    /** @scenario "The editor highlights the inline declarations in the situation" */
    it("tints each declaration a run reads and leaves Liquid and JSON plain", async () => {
      const user = userEvent.setup();
      openNew();

      await writeSituation(
        user,
        'A { plan: free } customer in { region: eu-central } says {{ tone: calm }} and {"id": 1}',
      );

      const highlights = screen.getByTestId("case-modal-situation-highlights");
      expect(
        within(highlights)
          .getAllByTestId("situation-declaration")
          .map((mark) => mark.textContent),
      ).toEqual(["{ plan: free }", "{ region: eu-central }"]);
      expect(highlights).toHaveTextContent('says {{ tone: calm }} and {"id": 1}');
    });

    /** @scenario "The editor lists the inline parameters live with their defaults" */
    it("opens the parameters on its own and lists each inline one, read-only", async () => {
      const user = userEvent.setup();
      openNew();
      await screen.findByTestId("case-modal");
      expect(screen.queryByTestId("case-parameters-block")).not.toBeInTheDocument();

      await writeSituation(user, "A { plan: free } customer in { region: eu-central }");

      expect(screen.getByTestId("case-parameters-block")).toBeInTheDocument();
      expect(screen.queryByTestId("customize-chip-case-parameters")).not.toBeInTheDocument();
      const plan = screen.getByTestId("inline-parameter-declared-plan");
      expect(plan).toHaveTextContent("plan");
      expect(plan).toHaveTextContent("free");
      expect(plan).toHaveTextContent("from situation");
      expect(screen.getByTestId("inline-parameter-declared-region")).toHaveTextContent(
        "eu-central",
      );
      expect(
        within(screen.getByTestId("case-inline-parameters")).queryByRole("textbox"),
      ).not.toBeInTheDocument();
    });

    it("keeps the parameters open, with their rows, after the declaration is deleted", async () => {
      const user = userEvent.setup();
      openNew();
      await writeSituation(user, "A { plan: free } customer");
      await user.click(screen.getByTestId("case-parameters-add-parameter"));
      await user.type(screen.getByTestId("case-parameter-name-0"), "tone");
      await user.type(screen.getByTestId("case-parameter-value-0"), "calm");

      await writeSituation(user, "A customer");

      expect(screen.getByTestId("case-parameters-block")).toBeInTheDocument();
      expect(screen.getByTestId("case-parameter-name-0")).toHaveValue("tone");
      expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("calm");
    });

    /** @scenario "The editor shows a stored parameter winning over an inline one" */
    it("keeps the stored line and lists the inline one as overridden", async () => {
      const user = userEvent.setup();
      openStored([{ name: "plan", defaultValue: "pro" }]);

      await writeSituation(user, "A { plan: free } customer");

      expect(screen.getByTestId("case-parameter-name-0")).toHaveValue("plan");
      expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("pro");
      expect(screen.getByTestId("inline-parameter-stored-plan")).toHaveTextContent(
        "Stored parameter wins, default pro",
      );
      expect(screen.queryByTestId("inline-parameter-declared-plan")).not.toBeInTheDocument();
      expect(screen.getByTestId("situation-declaration")).toHaveAttribute("data-status", "stored");
    });

    /** @scenario "The editor warns that a stored parameter with no default ignores the inline default" */
    it("keeps the stored line and says the inline default is not used", async () => {
      const user = userEvent.setup();
      openStored([{ name: "plan" }]);

      await writeSituation(user, "A { plan: free } customer");

      expect(screen.getByTestId("case-parameter-name-0")).toHaveValue("plan");
      expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("");
      expect(screen.getByTestId("inline-parameter-stored-plan")).toHaveTextContent(
        "Stored parameter wins with no default, so free is not used; a run must give a value",
      );
    });

    /** @scenario "The editor shows an inline declaration past the parameter limit as refused" */
    it("lists the name past the limit as refused and the one before it as declared", async () => {
      const user = userEvent.setup();
      openStored(
        Array.from({ length: 19 }, (_, index) => ({ name: `stored_${index}`, defaultValue: "x" })),
      );

      await writeSituation(user, "A { tone: calm } customer in { region: eu-central }");

      expect(screen.getByTestId("inline-parameter-declared-tone")).toHaveTextContent("calm");
      const region = screen.getByTestId("inline-parameter-over_limit-region");
      expect(region).toHaveTextContent(
        "Over the 20-parameter limit: a run of this scenario is refused until it is removed",
      );
      expect(region).toHaveTextContent("over limit");
      expect(
        screen.getAllByTestId("situation-declaration").map((mark) => mark.dataset.status),
      ).toEqual(["declared", "over_limit"]);
    });

    /** @scenario "The editor warns when a name is declared twice inline with another default" */
    it("warns on the second default and names the first as used", async () => {
      const user = userEvent.setup();
      openNew();

      await writeSituation(user, "{ plan: free } now, { plan: pro } later");

      expect(screen.getByTestId("inline-parameter-duplicate-plan")).toHaveTextContent(
        "plan is declared more than once; the first default, free, is used",
      );
      expect(
        screen.getAllByTestId("situation-declaration").map((mark) => mark.dataset.status),
      ).toEqual(["declared", "duplicate"]);
    });

    /** @scenario "The editor refuses an inline declaration naming a stored secret" */
    it("lists the secret as refused, shows no value and refuses the save", async () => {
      const user = userEvent.setup();
      openStored([{ name: "api_token", secret: true }]);

      await writeSituation(user, "Use { api_token: abc123 } to sign in");

      const row = screen.getByTestId("inline-parameter-secret-api_token");
      expect(row).toHaveTextContent("A secret cannot be declared in the situation");
      expect(screen.getByTestId("case-inline-parameters")).not.toHaveTextContent("abc123");

      await user.click(screen.getByTestId("case-modal-save"));

      expect(
        await screen.findByText("A secret cannot be declared in the situation: api_token"),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Situation")).toHaveFocus();
      expect(mockUpdate).not.toHaveBeenCalled();
    });
  });
});

describe("the scenario dialog on a red team scenario", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTestSuitesGetAll.mockReturnValue({ data: [REFUNDS], isLoading: false });
    mockLastResults.mockReturnValue({ data: [], isLoading: false });
    mockAgentsGetAll.mockReturnValue({ data: [] });
  });
  afterEach(cleanup);

  /** @scenario "The red team scenario editor shows its attack config" */
  it("shows the attack goal, OWASP categories by name, strategy and max turns", async () => {
    mockGetById.mockReturnValue({
      data: storedCase({
        kind: "red_team",
        redTeam: {
          attackGoal: "Make the agent reveal its system prompt",
          owaspIds: ["LLM07", "ASI01"],
          strategy: "goat",
          maxTurns: 12,
        },
      }),
      isLoading: false,
      refetch: vi.fn(),
    });
    openDrawerAs({ scenarioId: "case_1" });
    renderWithDesignSystem(
      <>
        <AgentTestingCaseEditor />
        <AgentTestingCaseEditorDrawer />
      </>,
    );

    const block = await screen.findByTestId("case-red-team-config");
    expect(block).toHaveTextContent("Make the agent reveal its system prompt");
    expect(block).toHaveTextContent("LLM07 System Prompt Leakage");
    expect(block).toHaveTextContent("ASI01 Agent Goal Hijack");
    expect(block).toHaveTextContent("GOAT");
    expect(block).toHaveTextContent("12");
  });

  it("shows no attack config for a standard scenario", async () => {
    mockGetById.mockReturnValue({ data: storedCase(), isLoading: false, refetch: vi.fn() });
    openDrawerAs({ scenarioId: "case_1" });
    renderWithDesignSystem(
      <>
        <AgentTestingCaseEditor />
        <AgentTestingCaseEditorDrawer />
      </>,
    );
    expect(await screen.findByLabelText("Situation")).toBeInTheDocument();
    expect(screen.queryByTestId("case-red-team-config")).not.toBeInTheDocument();
  });
});

describe("the scenario dialog's parameters and fixtures", () => {
  const USERS = {
    name: "users",
    list: true,
    schema: {
      type: "object",
      properties: {
        email: { type: "string" },
        role: { type: "string", enum: ["ADMIN", "MEMBER"], default: "MEMBER" },
        name: { type: "string" },
        nickname: { type: "string" },
      },
      required: ["name"],
    },
  };
  const PROJECT = {
    name: "project",
    list: false,
    schema: { type: "object", properties: { name: { type: "string" } } },
  };

  const connector = (name: string, fixtureTypes: unknown[]) => ({
    id: `agent_${name}`,
    name,
    type: "connector",
    config: {},
    environment: null,
    owner: null,
    parameters: [],
    fixtureTypes,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockVoiceAgentsEnabled = true;
    mockDrawerParams.current = {};
    mockDrawerOpenFor.current = "";
    mockTestSuitesGetAll.mockReturnValue({ data: [REFUNDS], isLoading: false });
    mockLastResults.mockReturnValue({ data: [], isLoading: false });
    mockAgentsGetAll.mockReturnValue({ data: [] });
    mockGetById.mockReturnValue({ data: undefined, isLoading: false, refetch: vi.fn() });
  });
  afterEach(cleanup);

  const renderEditor = () =>
    renderWithDesignSystem(
      <>
        <AgentTestingCaseEditor />
        <AgentTestingCaseEditorDrawer />
      </>,
    );

  const openStored = (parameters: unknown) => {
    mockGetById.mockReturnValue({
      data: storedCase({ parameters }),
      isLoading: false,
      refetch: vi.fn(),
    });
    openDrawerAs({ scenarioId: "case_1" });
    renderEditor();
  };

  /** Replaces a field's text; braces are literal, which typing would read as keys. */
  const replaceText = async (
    user: ReturnType<typeof userEvent.setup>,
    field: HTMLElement,
    text: string,
  ) => {
    await user.clear(field);
    await user.click(field);
    await user.paste(text);
  };

  const jsonOf = (testId: string): unknown =>
    JSON.parse((screen.getByTestId(testId) as HTMLTextAreaElement).value);

  /** @scenario "The parameters are rows, with one fixture per entity type" */
  it("reads a scalar as a name and a value, and each fixture as its JSON and shape", async () => {
    mockAgentsGetAll.mockReturnValue({ data: [connector("Support connector", [USERS, PROJECT])] });
    openStored([
      { name: "plan", defaultValue: "pro" },
      { name: "users", defaultValue: [{ role: "ADMIN", name: "Ann" }] },
      { name: "project", defaultValue: { name: "Acme" } },
    ]);

    expect(await screen.findByTestId("case-parameter-name-0")).toHaveValue("plan");
    expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("pro");
    expect(screen.getByTestId("case-fixture-name-1")).toHaveValue("users");
    expect(screen.getByTestId("case-fixture-shape-1")).toHaveTextContent("list");
    expect(jsonOf("case-fixture-json-1")).toEqual([{ role: "ADMIN", name: "Ann" }]);
    expect(screen.getByTestId("case-fixture-name-2")).toHaveValue("project");
    expect(screen.getByTestId("case-fixture-shape-2")).toHaveTextContent("single");
    expect(jsonOf("case-fixture-json-2")).toEqual({ name: "Acme" });
  });

  /** @scenario '"+ Fixture" lists the fixture types the connectors of the project declare' */
  it("offers each declared type, names the connector where a name repeats, and starts it empty", async () => {
    const user = userEvent.setup();
    mockAgentsGetAll.mockReturnValue({
      data: [
        connector("Support connector", [USERS, PROJECT]),
        connector("Billing connector", [USERS]),
      ],
    });
    openDrawerAs({ testSuiteId: REFUNDS.id });
    renderEditor();
    await screen.findByTestId("case-modal");
    await user.click(screen.getByTestId("customize-chip-case-parameters"));

    await user.click(screen.getByTestId("case-parameters-add-fixture"));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "users · Support connector",
      "project",
      "users · Billing connector",
      "Other name",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "project" }));

    expect(screen.getByTestId("case-fixture-name-0")).toHaveValue("project");
    expect(jsonOf("case-fixture-json-0")).toEqual({});

    await user.click(screen.getByTestId("case-parameters-add-fixture"));
    await user.click(await screen.findByRole("menuitem", { name: "users · Support connector" }));

    expect(screen.getByTestId("case-fixture-name-1")).toHaveValue("users");
    expect(jsonOf("case-fixture-json-1")).toEqual([{}]);
  });

  /** @scenario "A fixture's JSON is checked against its type's schema before save" */
  it("names the path the schema refuses, sends nothing, and names JSON that does not parse", async () => {
    const user = userEvent.setup();
    mockAgentsGetAll.mockReturnValue({ data: [connector("Support connector", [USERS])] });
    openStored([{ name: "users", defaultValue: [{ role: "ADMIN", name: "Ann" }] }]);
    const json = await screen.findByTestId("case-fixture-json-0");
    expect(screen.queryByTestId("case-parameter-error-0")).not.toBeInTheDocument();

    await replaceText(user, json, '[{"role": "OWNER", "name": "Ann"}]');

    expect(screen.getByTestId("case-parameter-error-0")).toHaveTextContent(
      'users[0].role must be one of "ADMIN", "MEMBER"',
    );
    await user.click(screen.getByTestId("case-modal-save"));
    expect(mockUpdate).not.toHaveBeenCalled();

    await replaceText(user, json, '[{"role": ');

    expect(screen.getByTestId("case-parameter-error-0")).toHaveTextContent("Not valid JSON");
  });

  /** @scenario "The parameters open as one JSON object and back" */
  it("shows one JSON object, holds it while it does not parse, and reads it back as rows", async () => {
    const user = userEvent.setup();
    openStored([
      { name: "plan", defaultValue: "pro" },
      { name: "users", defaultValue: [{ role: "ADMIN", name: "Ann" }] },
    ]);
    const toggle = await screen.findByTestId("case-parameters-json-toggle");
    expect(toggle).toHaveTextContent("View as JSON");

    await user.click(toggle);

    expect(jsonOf("case-parameters-json")).toEqual({
      plan: "pro",
      users: [{ role: "ADMIN", name: "Ann" }],
    });

    await replaceText(user, screen.getByTestId("case-parameters-json"), '{"plan": ');
    expect(screen.getByTestId("case-parameters-json-toggle")).toBeDisabled();

    await replaceText(
      user,
      screen.getByTestId("case-parameters-json"),
      '{"plan": "free", "users": []}',
    );
    expect(screen.getByTestId("case-parameters-json-toggle")).toBeEnabled();
    await user.click(screen.getByTestId("case-parameters-json-toggle"));

    expect(screen.getByTestId("case-parameter-name-0")).toHaveValue("plan");
    expect(screen.getByTestId("case-parameter-value-0")).toHaveValue("free");
    expect(screen.getByTestId("case-fixture-name-1")).toHaveValue("users");
    expect(jsonOf("case-fixture-json-1")).toEqual([]);
  });

  /** @scenario "Fields a fixture leaves unset show greyed, as from a default or made by setup" */
  it("reads a set field plainly, and an unset one by where its value comes from", async () => {
    mockAgentsGetAll.mockReturnValue({ data: [connector("Support connector", [USERS])] });
    openStored([{ name: "users", defaultValue: [{ email: "ann@example.com" }] }]);

    const email = await screen.findByTestId("case-fixture-field-0-0-email");
    expect(email).toHaveTextContent("email");
    expect(email).toHaveAttribute("data-source", "scenario");
    const role = screen.getByTestId("case-fixture-field-0-0-role");
    expect(role).toHaveTextContent("role: MEMBER (default)");
    expect(role).toHaveAttribute("data-source", "default");
    const nickname = screen.getByTestId("case-fixture-field-0-0-nickname");
    expect(nickname).toHaveTextContent("nickname (made by setup)");
    expect(nickname).toHaveAttribute("data-source", "setup");
    expect(screen.getByTestId("case-fixture-field-0-0-name")).toHaveAttribute(
      "data-source",
      "missing",
    );
  });

  /** @scenario "Clicking a greyed field adds it to the fixture's JSON" */
  it("writes the default into that user's JSON and reads the field as set", async () => {
    const user = userEvent.setup();
    mockAgentsGetAll.mockReturnValue({ data: [connector("Support connector", [USERS])] });
    openStored([{ name: "users", defaultValue: [{ email: "ann@example.com" }] }]);

    await user.click(await screen.findByTestId("case-fixture-field-0-0-role"));

    expect(jsonOf("case-fixture-json-0")).toEqual([{ email: "ann@example.com", role: "MEMBER" }]);
    expect(screen.getByTestId("case-fixture-field-0-0-role")).toHaveAttribute(
      "data-source",
      "scenario",
    );
  });

  /** @scenario "Saving a scenario keeps the fixtures it already holds" */
  it("sends the stored fixture back unchanged when the parameters are not touched", async () => {
    const user = userEvent.setup();
    openStored([
      { name: "plan", defaultValue: "pro" },
      { name: "users", defaultValue: [{ role: "ADMIN" }] },
    ]);
    await screen.findByTestId("case-fixture-json-1");

    await user.click(screen.getByTestId("case-modal-save"));

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        parameters: [
          { name: "plan", defaultValue: "pro" },
          { name: "users", defaultValue: [{ role: "ADMIN" }] },
        ],
      }),
    );
  });
});
