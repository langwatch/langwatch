/**
 * @vitest-environment jsdom
 * @see modules/scenario/specs/run-drawer-parameters.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus, SimulationVerdict } from "@langwatch/scenario-contract";
import type { ScenarioHookResult, ScenarioRunData } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ runState: null as ScenarioRunData | null }));

vi.mock("../../../../../behavior/scenario-api.ts", () => ({
  api: { agents: { getAll: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    prompts: { getAllPromptsForProject: { useQuery: () => ({ data: [] }) } },
  },
}));

/** The slice of the scenario client the drawer reads; anything else throws by name. */
type DrawerClient = {
  useUtils: () => { scenarios: { getRunState: RunStateUtils } };
  scenarios: {
    getRunState: { useQuery: () => { data: ScenarioRunData | null; error: null } };
    getByIdIncludingArchived: { useQuery: () => { data: { archivedAt: null } } };
    getBatchRunData: { useQuery: () => { data: undefined } };
  };
};
type RunStateUtils = { invalidate: (input?: { scenarioRunId: string }) => Promise<void> };

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: createApiFixture<DrawerClient>(
    {
      // A settled run with a verdict is never re-read, so invalidate stays unconfigured.
      useUtils: () => ({
        scenarios: {
          getRunState: createApiFixture<RunStateUtils>({}, "scenarioClient.utils.getRunState"),
        },
      }),
      scenarios: {
        getRunState: { useQuery: () => ({ data: mocks.runState, error: null }) },
        getByIdIncludingArchived: { useQuery: () => ({ data: { archivedAt: null } }) },
        getBatchRunData: { useQuery: () => ({ data: undefined }) },
      },
    },
    "scenarioClient",
  ),
}));
vi.mock("../../../../../model/scenario-host.ts", () => ({
  useScenarioHost: () => ({ hasPermission: () => true, isLoading: () => false }),
}));
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), openDrawer: vi.fn() }),
  useDrawerParams: () => ({ scenarioRunId: "run_1" }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "test-project" } }),
}));
vi.mock("../../../../../behavior/use-deja-view-link.ts", () => ({
  useDejaViewLink: () => ({ href: null }),
}));
vi.mock("../../../../../behavior/use-drawer-run-callbacks.ts", () => ({
  useDrawerRunCallbacks: () => ({ onRunComplete: vi.fn(), onRunFailed: vi.fn() }),
}));
vi.mock("../../../../../behavior/suites/use-cancel-scenario-run.ts", () => ({
  isCancellableStatus: () => false,
  useCancelScenarioRun: () => ({ cancelJob: vi.fn() }),
}));
vi.mock("../../../simulations/use-run-again-actions.ts", () => ({
  useRunAgainActions: () => ({}),
}));
vi.mock("../../../../../behavior/use-simulation-streaming-state.ts", () => ({
  useSimulationStreamingState: () => ({
    streamingMessages: [],
    handleStreamingEvent: vi.fn(),
    reconcileWithServer: vi.fn(),
  }),
}));
vi.mock("../../../../../behavior/use-simulation-update-listener.ts", () => ({
  useSimulationUpdateListener: () => ({ isConnected: true }),
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: vi.fn(), query: {}, pathname: "/" }),
}));

import { AgentTestingRunDrawer } from "../agent-testing-run-drawer.tsx";

const SETUP_OK: ScenarioHookResult = { status: "ok", durationMs: 400, state: { order_id: "42" } };

function buildRunState({
  parameters,
  secretParameterNames,
  withSetup = false,
}: {
  parameters?: Record<string, unknown>;
  secretParameterNames?: string[];
  withSetup?: boolean;
}): ScenarioRunData {
  return {
    scenarioId: "scenario_1",
    batchRunId: "batch_1",
    scenarioRunId: "run_1",
    name: "Refund a duplicate charge",
    status: ScenarioRunStatus.SUCCESS,
    metadata: {
      ...(parameters ? { parameters } : {}),
      ...(secretParameterNames ? { secretParameterNames } : {}),
      langwatch: {
        targetReferenceId: "agent_shop",
        targetType: "connected",
        ...(withSetup ? { hooks: { setup: SETUP_OK } } : {}),
      },
    },
    results: {
      verdict: SimulationVerdict.SUCCESS,
      reasoning: "All criteria met",
      metCriteria: ["Refunds the duplicate"],
      unmetCriteria: [],
    },
    messages: [],
    timestamp: 1785177315009,
    durationInMs: 8400,
  };
}

function renderDrawer() {
  renderWithDesignSystem(<AgentTestingRunDrawer open={true} />);
}

describe("<AgentTestingRunDrawer/> parameters", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    mocks.runState = null;
    vi.clearAllMocks();
  });

  describe("given a run with parameters and a setup band", () => {
    const arrange = () => {
      mocks.runState = buildRunState({
        parameters: { account_tier: "platinum" },
        withSetup: true,
      });
      renderDrawer();
    };

    /** @scenario "The agent testing run drawer lists the parameters above the conversation" */
    it("reads the parameters before the setup band", () => {
      arrange();

      const parameters = screen.getByTestId("run-parameters");
      const setup = screen.getByTestId("hook-band-setup");
      expect(
        parameters.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    /** @scenario "The agent testing run drawer lists the parameters above the conversation" */
    it("keeps no parameters footer under the results", () => {
      arrange();

      expect(screen.queryByTestId("wide-drawer-results-footer")).toBeNull();
      expect(screen.getAllByTestId("run-parameters")).toHaveLength(1);
    });
  });

  describe("given a run that recorded no parameters", () => {
    /** @scenario "A run that recorded no parameters shows no parameters" */
    it("shows no parameters band", () => {
      mocks.runState = buildRunState({});
      renderDrawer();

      expect(screen.queryByTestId("run-drawer-parameters")).toBeNull();
      expect(screen.queryByTestId("run-parameters")).toBeNull();
    });
  });

  describe("given a run with a plain value, a list and a secret", () => {
    const arrange = () => {
      mocks.runState = buildRunState({
        parameters: {
          seats: 12,
          users: [{ email: "ada@example.com", role: "ADMIN" }],
        },
        secretParameterNames: ["api_token"],
      });
      renderDrawer();
    };

    /** @scenario "A plain value reads as text marked as a value" */
    it("marks the plain value as a value", () => {
      arrange();

      const row = screen.getByTestId("run-parameter-seats");
      expect(row).toHaveTextContent("12");
      expect(row).toHaveTextContent("Value");
    });

    /** @scenario "A secret reads as its name and a mask marked as a secret" */
    it("masks the secret and marks it as a secret", () => {
      arrange();

      expect(screen.getByTestId("run-parameter-api_token").textContent).toBe(
        "api_token••••••••Secret",
      );
    });

    /** @scenario "An object or list reads as one line of JSON that opens into the whole value" */
    it("opens the list into its whole JSON with a copy button", async () => {
      const user = userEvent.setup();
      arrange();

      expect(screen.getByTestId("run-parameter-users")).toHaveTextContent("JSON");
      expect(screen.queryByTestId("run-parameter-json-users")).toBeNull();

      await user.click(screen.getByRole("button", { name: "users as JSON" }));

      const json = await screen.findByTestId("run-parameter-json-users");
      expect(json).toHaveTextContent('"role": "ADMIN"');
      expect(within(json).getByRole("button", { name: "Fold value" })).toBeInTheDocument();
      expect(within(json).getByRole("button", { name: "Copy users" })).toBeInTheDocument();
    });
  });

  describe("given a list holding a long string with quotes", () => {
    const note = `${"a".repeat(200)}Z said "hi"`;

    /** @scenario "An object or list reads as one line of JSON that opens into the whole value" */
    it("opens into every character, cutting no string short", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({ parameters: { users: [{ note }] } });
      renderDrawer();

      await user.click(screen.getByRole("button", { name: "users as JSON" }));

      const json = await screen.findByTestId("run-parameter-json-users");
      expect(json).toHaveTextContent(`"note": "${note}"`);
    });
  });
});
