/**
 * @vitest-environment jsdom
 * @see specs/scenarios/scenario-run-parameters.feature
 * @see specs/scenarios/secret-run-parameters.feature
 * @see modules/scenario/specs/run-drawer-parameters.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import type { ScenarioRunData } from "@langwatch/scenario-contract";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

        expect(screen.getByTestId("run-parameters").textContent).toBe("api_token••••••••Secret");
      });

      /** @scenario "A secret reads as its name and a mask marked as a secret" */
      it("marks the secret row as a secret", () => {
        mocks.runState = buildRunState({ secretParameterNames: ["api_token"] });

        renderDrawer();

        const row = screen.getByTestId("run-parameter-api_token");
        expect(row).toHaveTextContent("••••••••");
        expect(row).toHaveTextContent("Secret");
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

  describe("given a run that resolved a plain value", () => {
    describe("when the drawer opens", () => {
      /** @scenario "A plain value reads as text marked as a value" */
      it("shows the value marked as a value", () => {
        mocks.runState = buildRunState({ parameters: { seats: 12 } });

        renderDrawer();

        const row = screen.getByTestId("run-parameter-seats");
        expect(row).toHaveTextContent("12");
        expect(row).toHaveTextContent("Value");
      });
    });
  });

  describe("given a run whose users value is a list of one user", () => {
    const arrange = () => {
      mocks.runState = buildRunState({
        parameters: { users: [{ email: "ada@example.com", role: "ADMIN" }] },
      });
      renderDrawer();
    };

    describe("when the drawer opens", () => {
      /** @scenario "An object or list reads as one line of JSON that opens into the whole value" */
      it("marks the row as JSON and shows it on one closed line", () => {
        arrange();

        const row = screen.getByTestId("run-parameter-users");
        expect(row).toHaveTextContent("JSON");
        expect(row).toHaveTextContent('[{"email":"ada@example.com","role":"ADMIN"}]');
        expect(screen.getByRole("button", { name: "users as JSON" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        expect(screen.queryByTestId("run-parameter-json-users")).toBeNull();
      });
    });

    describe("when the reader opens the row", () => {
      /** @scenario "An object or list reads as one line of JSON that opens into the whole value" */
      it("shows the whole value as JSON with a button to copy it", async () => {
        const user = userEvent.setup();
        arrange();

        await user.click(screen.getByRole("button", { name: "users as JSON" }));

        const json = await screen.findByTestId("run-parameter-json-users");
        expect(json).toHaveTextContent('"email": "ada@example.com"');
        expect(json).toHaveTextContent('"role": "ADMIN"');
        expect(within(json).getByRole("button", { name: "Copy users" })).toBeInTheDocument();
      });
    });
  });

  describe("given a run that resolved none", () => {
    describe("when the drawer opens", () => {
      /** @scenario "A run that recorded no parameters shows no parameters" */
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
    const arrange = () => {
      mocks.runState = buildRunState({
        parameters: { account_tier: "platinum" },
        langwatch: {
          targetReferenceId: "agent_1",
          hooks: { setup: { status: "ok", durationMs: 400, state: { a: "1" } } },
        },
      });
      renderDrawer();
    };

    describe("when the drawer opens", () => {
      /** @scenario "The run detail drawer lists the parameters before anything else" */
      it("makes the parameters the first section", () => {
        arrange();

        expect(document.querySelector("[data-section]")).toHaveAttribute(
          "data-section",
          "parameters",
        );
      });

      /** @scenario "The run detail drawer lists the parameters before anything else" */
      it("reads the parameters before the setup band", () => {
        arrange();

        const parameters = screen.getByTestId("run-parameters");
        const setup = screen.getByTestId("hook-band-setup");
        expect(
          parameters.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });
    });
  });
});
