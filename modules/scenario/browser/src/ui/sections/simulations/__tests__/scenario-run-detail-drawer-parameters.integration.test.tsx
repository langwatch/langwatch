/**
 * @vitest-environment jsdom
 * @see specs/scenarios/scenario-run-parameters.feature
 * @see specs/scenarios/secret-run-parameters.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import type { ScenarioRunData } from "@langwatch/scenario-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runState: null as ScenarioRunData | null,
}));

vi.mock("../../../../behavior/scenario-api.ts", () => ({
  api: {
    agents: {
      getAll: {
        useQuery: () => ({ data: [] }),
      },
    },
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    prompts: {
      getAllPromptsForProject: {
        useQuery: () => ({ data: [] }),
      },
    },
  },
}));

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    scenarios: {
      getRunState: {
        useQuery: () => ({ data: mocks.runState, error: null }),
      },
      getByIdIncludingArchived: {
        useQuery: () => ({ data: undefined }),
      },
    },
  },
}));

// Child drawers and modals reach for tRPC and the router of their own; the
// parameters section is composed above them.
vi.mock("../../scenarios/run-scenario-modal.tsx", () => ({
  RunScenarioModal: () => null,
}));
vi.mock("../../scenarios/scenario-form-drawer.tsx", () => ({
  ScenarioFormDrawer: () => null,
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), openDrawer: vi.fn() }),
  useDrawerParams: () => ({ scenarioRunId: "run_1" }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project_1", slug: "test-project" },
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
    hasPersistedTarget: false,
  }),
}));
vi.mock("../../../../behavior/use-simulation-streaming-state.ts", () => ({
  useSimulationStreamingState: () => ({
    streamingMessages: [],
    handleStreamingEvent: vi.fn(),
    reconcileWithServer: vi.fn(),
  }),
}));
vi.mock("../../../../behavior/use-simulation-update-listener.ts", () => ({
  useSimulationUpdateListener: () => ({ isConnected: true }),
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: vi.fn(), query: {}, pathname: "/" }),
}));

import { ScenarioRunDetailDrawer } from "../scenario-run-detail-drawer.tsx";

function buildRunState(metadata: Record<string, unknown> | null) {
  return {
    scenarioId: "scenario_1",
    batchRunId: "batch_1",
    scenarioRunId: "run_1",
    name: "Refund request",
    status: ScenarioRunStatus.SUCCESS,
    metadata,
    results: null,
    messages: [],
    timestamp: 1785177315009,
    durationInMs: 8400,
  };
}

function renderDrawer() {
  renderWithDesignSystem(<ScenarioRunDetailDrawer open={true} />);
}

describe("<ScenarioRunDetailDrawer/> parameters", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    mocks.runState = null;
    vi.clearAllMocks();
  });

  describe("given a run that resolved parameter values", () => {
    describe("when the drawer opens", () => {
      /** @scenario "Resolved parameter values are recorded on the run and shown in the run detail drawer" */
      it("shows each name holding the value the run used", () => {
        mocks.runState = buildRunState({
          parameters: { account_tier: "platinum", seats: 12 },
        });

        renderDrawer();

        const section = screen.getByTestId("run-parameters");
        expect(section).toHaveTextContent("account_tier");
        expect(section).toHaveTextContent("platinum");
        expect(section).toHaveTextContent("seats");
        expect(section).toHaveTextContent("12");
      });
    });
  });

  describe("given a run that used a secret parameter", () => {
    describe("when the drawer opens", () => {
      /** @scenario "The run detail drawer masks secret parameter values" */
      it("names the secret and shows a mask in place of a value", () => {
        mocks.runState = buildRunState({
          parameters: { account_tier: "platinum" },
          secretParameterNames: ["api_token"],
        });

        renderDrawer();

        const section = screen.getByTestId("run-parameters");
        expect(section).toHaveTextContent("api_token");
        expect(section).toHaveTextContent("••••••••");
        expect(section).toHaveTextContent("account_tier");
      });

      /** @scenario "The run detail drawer masks secret parameter values" */
      it("carries no value for the secret anywhere in the section", () => {
        mocks.runState = buildRunState({
          secretParameterNames: ["api_token"],
          // A run recorded by a build that wrote more than the names must not
          // put any of it on screen.
          secretParameters: { api_token: "tok-live-1" },
        });

        renderDrawer();

        expect(screen.getByTestId("run-parameters").textContent).toBe("api_token••••••••");
      });

      it("shows the section for a run whose only parameters are secret", () => {
        mocks.runState = buildRunState({
          secretParameterNames: ["api_token"],
        });

        renderDrawer();

        expect(screen.getByTestId("run-parameters")).toBeInTheDocument();
      });

      it("ignores a recorded shape it cannot read", () => {
        mocks.runState = buildRunState({ secretParameterNames: "api_token" });

        renderDrawer();

        expect(screen.queryByTestId("run-parameters")).toBeNull();
      });
    });
  });

  describe("given a run that resolved none", () => {
    describe("when the drawer opens", () => {
      it("shows no parameters section at all", () => {
        for (const metadata of [
          null,
          { langwatch: { targetReferenceId: "agent_1" } },
          { parameters: {} },
        ]) {
          mocks.runState = buildRunState(metadata);
          renderDrawer();

          expect(screen.queryByTestId("run-parameters")).toBeNull();
          cleanup();
        }
      });
    });
  });

  describe("given a run with parameters and a setup band", () => {
    describe("when the drawer opens", () => {
      it("reads the parameters above the setup band", () => {
        mocks.runState = buildRunState({
          parameters: { account_tier: "platinum" },
          langwatch: {
            targetReferenceId: "agent_1",
            hooks: { setup: { status: "ok", durationMs: 400, state: { a: "1" } } },
          },
        });

        renderDrawer();

        const parameters = screen.getByTestId("run-parameters");
        const setup = screen.getByTestId("hook-band-setup");
        expect(
          parameters.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });
    });
  });
});
