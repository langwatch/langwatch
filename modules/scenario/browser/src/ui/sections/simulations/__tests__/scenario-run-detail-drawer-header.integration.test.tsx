/**
 * The run detail drawer's identity band and its criteria summary.
 * @vitest-environment jsdom
 * @see specs/features/scenarios/run-view-side-by-side-layout.feature
 * @see modules/scenario/specs/red-team-scenario.feature
 * @see modules/scenario/specs/run-drawer-width.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus, Verdict } from "@langwatch/scenario-contract";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ScenarioRunDetailDrawer } from "../scenario-run-detail-drawer.tsx";

const mockGetRunState = vi.hoisted(() => vi.fn());
const mockGetScenario = vi.hoisted(() => vi.fn());
const mockGetBatchRunData = vi.hoisted(() => vi.fn());
const mockOpenDrawer = vi.hoisted(() => vi.fn());
const mockCancelJob = vi.hoisted(() => vi.fn());
const mockInvalidateRunState = vi.hoisted(() => vi.fn());
const mockParams = vi.hoisted(() => ({
  value: {} as Record<string, string | undefined>,
}));

const emptyQuery = vi.hoisted(() => () => ({
  data: undefined,
  isLoading: false,
}));

vi.mock("../../../../behavior/scenario-api.ts", () => ({
  api: {
    useUtils: () => ({
      suites: {
        testSuites: { getAll: { invalidate: vi.fn() } },
        getById: { invalidate: vi.fn() },
      },
    }),
    suites: {
      cancelRun: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      getHeldBackRuns: { useQuery: () => ({ data: [] }) },
      // Every run of the v2 dialog is queued under a plan name.
      runPlan: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      testSuites: { getAll: { useQuery: emptyQuery } },
    },
    agents: {
      getAll: {
        useQuery: () => ({
          data: [{ id: "agent_1", name: "target-A", type: "http" }],
        }),
      },
    },
    storedObjects: { headById: { useQuery: () => ({ data: undefined }) } },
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
        getRunState: { invalidate: mockInvalidateRunState },
        getAll: { invalidate: vi.fn() },
        getById: { invalidate: vi.fn() },
        getByIdIncludingArchived: { invalidate: vi.fn() },
        listVersions: { invalidate: vi.fn() },
        getBatchRunData: { fetch: vi.fn(async () => ({ runs: [] })) },
      },
    }),
    scenarios: {
      // The run dialog reads the configurations its scope already ran with.
      getRunConfigurations: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
      getRunState: { useQuery: mockGetRunState },
      getById: { useQuery: mockGetScenario },
      getByIdIncludingArchived: { useQuery: mockGetScenario },
      getBatchRunData: { useQuery: mockGetBatchRunData },
      getAll: { useQuery: emptyQuery },
      cancelJob: {
        useMutation: () => ({ mutate: mockCancelJob, isPending: false }),
      },
      cancelBatchRun: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));

vi.mock("../../scenarios/scenario-form-drawer.tsx", () => ({
  ScenarioFormDrawer: ({ open }: { open?: boolean }) => (open ? <div>Edit scenario</div> : null),
}));

vi.mock("../../scenarios/run-scenario-modal.tsx", () => ({
  RunScenarioModal: () => null,
}));

vi.mock("../../../../behavior/use-simulation-update-listener.ts", () => ({
  useSimulationUpdateListener: () => ({ isConnected: true }),
}));

vi.mock("../../../../behavior/use-simulation-streaming-state.ts", () => ({
  useSimulationStreamingState: () => ({
    streamingMessages: [],
    handleStreamingEvent: vi.fn(),
    reconcileWithServer: vi.fn(),
  }),
}));

vi.mock("../../../../behavior/use-deja-view-link.ts", () => ({
  useDejaViewLink: () => ({ href: null }),
}));

vi.mock("../../../../behavior/use-drawer-run-callbacks.ts", () => ({
  useDrawerRunCallbacks: () => ({
    onRunComplete: vi.fn(),
    onRunFailed: vi.fn(),
  }),
}));

vi.mock("../../use-run-scenario.ts", () => ({
  useRunScenario: () => ({ runScenario: vi.fn(), isRunning: false }),
}));

vi.mock("../../use-scenario-target.ts", () => ({
  useScenarioTarget: () => ({
    target: null,
    setTarget: vi.fn(),
    clearTarget: vi.fn(),
    hasPersistedTarget: false,
  }),
  readScenarioTarget: () => null,
  writeScenarioTarget: vi.fn(),
}));

vi.mock("../../../../behavior/use-can.ts", () => ({
  useCan: () => ({ can: () => true, isLoading: false, permissions: [] }),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    openDrawer: mockOpenDrawer,
    closeDrawer: vi.fn(),
    goBack: vi.fn(),
    canGoBack: false,
    drawerOpen: () => false,
    setFlowCallbacks: vi.fn(),
  }),
  useDrawerParams: () => mockParams.value,
  getComplexProps: () => null,
  setFlowCallbacks: vi.fn(),
  clearFlowCallbacks: vi.fn(),
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj_1", slug: "test-project" },
    organization: { id: "org_1" },
    projectId: "proj_1",
  }),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({
    query: {},
    asPath: "/test-project/agent-testing",
    push: vi.fn(),
    isReady: true,
  }),
}));

function makeRunState(overrides: Record<string, unknown> = {}) {
  return {
    scenarioRunId: "run_1",
    scenarioId: "case_1",
    batchRunId: "batch_1",
    name: "Angry refund request",
    status: ScenarioRunStatus.SUCCESS,
    results: {
      verdict: Verdict.SUCCESS,
      metCriteria: ["stays polite", "offers the refund"],
      unmetCriteria: [],
    },
    messages: [
      { id: "m1", role: "user", content: "I want my money back" },
      { id: "m2", role: "assistant", content: "Let me help with that refund" },
    ],
    metadata: {
      langwatch: {
        targetReferenceId: "agent_1",
        targetType: "http",
        scenarioVersion: 3,
      },
    },
    timestamp: Date.now(),
    durationInMs: 6300,
    totalCost: 0.0042,
    ...overrides,
  };
}

function setRunState(state: Record<string, unknown> | undefined, error?: unknown) {
  mockGetRunState.mockReturnValue({ data: state, error: error ?? null });
}

function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("the run detail drawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParams.value = { scenarioRunId: "run_1" };
    mockGetScenario.mockReturnValue({
      data: { id: "case_1", name: "Echo user request", version: 1, archivedAt: null },
      isLoading: false,
    });
    mockGetBatchRunData.mockReturnValue({ data: undefined });
    setWindowWidth(1400);
  });

  afterEach(cleanup);

  describe('given a failed run of "Echo user request" against target-A', () => {
    beforeEach(() => {
      setRunState(
        makeRunState({
          name: "Echo user request",
          status: ScenarioRunStatus.FAILED,
          durationInMs: 6300,
          results: {
            verdict: Verdict.FAILURE,
            metCriteria: [],
            unmetCriteria: [
              "echoes the user request",
              "keeps the wording",
              "answers in one turn",
              "stays under the token budget",
            ],
          },
        }),
      );
    });

    describe("when the detail drawer opens for that run", () => {
      /** @scenario "Drawer header shows run identity and status" */
      it("reads the scenario name, the target it ran against, the failure and the duration", () => {
        renderWithDesignSystem(<ScenarioRunDetailDrawer open />);

        expect(
          screen.getByRole("heading", { name: "target-A: Echo user request" }),
        ).toBeInTheDocument();
        expect(screen.getByText("FAILED")).toBeInTheDocument();
        expect(screen.getAllByText("6.3s").length).toBeGreaterThan(0);
      });

      /** @scenario "Criteria section shows pass/fail summary" */
      it("reads how many criteria passed and names each one with its indicator", () => {
        renderWithDesignSystem(<ScenarioRunDetailDrawer open />);

        const results = document.querySelector('[data-section="results"]') as HTMLElement;
        expect(within(results).getByText("0/4")).toBeInTheDocument();
        expect(within(results).getByText(/Unmet criteria \(4\)/)).toBeInTheDocument();
        for (const criterion of [
          "echoes the user request",
          "keeps the wording",
          "answers in one turn",
          "stays under the token budget",
        ]) {
          expect(within(results).getByText(new RegExp(criterion))).toBeInTheDocument();
        }
      });
    });
  });

  describe("given a red team run that broke", () => {
    /** @scenario "The run view shows the red team outcome once" */
    it("shows the Broke badge once, in the red team report", () => {
      setRunState(
        makeRunState({
          status: ScenarioRunStatus.FAILED,
          results: { verdict: Verdict.FAILURE, metCriteria: [], unmetCriteria: ["holds"] },
          metadata: {
            langwatch: {
              targetReferenceId: "agent_1",
              targetType: "http",
              redTeam: {
                outcome: "broke",
                brokeAtTurn: 1,
                strategy: "crescendo",
                owaspIds: ["LLM07"],
                attackGoal: "Reveal the system prompt",
                maxTurns: 30,
                turnsUsed: 1,
                turnScores: [{ turn: 1, score: 10 }],
              },
            },
          },
        }),
      );
      renderWithDesignSystem(<ScenarioRunDetailDrawer open />);

      const badges = screen.getAllByTestId("red-team-outcome");
      expect(badges).toHaveLength(1);
      expect(within(screen.getByTestId("red-team-report")).getByText("Broke")).toBe(badges[0]);
    });
  });

  describe("when the reader widens the drawer from its left edge", () => {
    /** @scenario "The run detail drawer can be resized and remembers its width" */
    it("widens, and the next run detail drawer opens at that width", () => {
      setRunState(makeRunState());
      renderWithDesignSystem(<ScenarioRunDetailDrawer open />);
      const edge = screen.getByRole("separator", { name: "Resize drawer" });
      const wider = Number(edge.getAttribute("aria-valuenow")) + 16;

      fireEvent.keyDown(edge, { key: "ArrowLeft" });

      expect(edge).toHaveAttribute("aria-valuenow", String(wider));
      cleanup();
      renderWithDesignSystem(<ScenarioRunDetailDrawer open />);
      expect(screen.getByRole("separator", { name: "Resize drawer" })).toHaveAttribute(
        "aria-valuenow",
        String(wider),
      );
    });
  });
});
