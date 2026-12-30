/**
 * @vitest-environment jsdom
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus, SimulationVerdict } from "@langwatch/scenario-contract";
import type {
  ScenarioHookResult,
  ScenarioRunData,
  ScenarioRunHooks,
  SimulationRunMetadata,
} from "@langwatch/scenario-contract";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

type ModalTarget = { type: string; id: string } | null;
type RunModalProps = {
  open: boolean;
  initialTarget?: ModalTarget;
  onRun: (target: ModalTarget, shouldRemember: boolean) => void;
};

const mocks = vi.hoisted(() => ({
  runState: null as ScenarioRunData | null,
  runScenario: vi.fn(),
  runModalProps: null as RunModalProps | null,
}));

vi.mock("../../../../behavior/scenario-api.ts", () => ({
  api: { agents: { getAll: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    prompts: { getAllPromptsForProject: { useQuery: () => ({ data: [] }) } },
  },
}));
vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    scenarios: {
      getRunState: { useQuery: () => ({ data: mocks.runState, error: null }) },
      getByIdIncludingArchived: { useQuery: () => ({ data: { archivedAt: null } }) },
    },
  },
}));
vi.mock("../../scenarios/run-scenario-modal.tsx", () => ({
  RunScenarioModal: (props: RunModalProps) => {
    mocks.runModalProps = props;
    return null;
  },
}));
vi.mock("../../scenarios/scenario-form-drawer.tsx", () => ({ ScenarioFormDrawer: () => null }));
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: vi.fn(), openDrawer: vi.fn() }),
  useDrawerParams: () => ({ scenarioRunId: "run_1" }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "test-project" } }),
}));
vi.mock("../../../../behavior/use-deja-view-link.ts", () => ({
  useDejaViewLink: () => ({ href: null }),
}));
vi.mock("../../../../behavior/use-drawer-run-callbacks.ts", () => ({
  useDrawerRunCallbacks: () => ({ onRunComplete: vi.fn(), onRunFailed: vi.fn() }),
}));
vi.mock("../../use-run-scenario.ts", () => ({
  useRunScenario: () => ({ runScenario: mocks.runScenario, isRunning: false }),
}));
vi.mock("../../use-scenario-target.ts", () => ({
  useScenarioTarget: () => ({ target: null, setTarget: vi.fn(), hasPersistedTarget: false }),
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
// Trace lends the thread; a synchronous stand-in keeps this suite on what the drawer passes it.
vi.mock("../../../../behavior/lent-trace.tsx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ConversationThread: (await import("./stub-conversation-thread.tsx")).StubConversationThread,
}));

import { ScenarioRunDetailDrawer } from "../scenario-run-detail-drawer.tsx";

const PASSED: ScenarioRunData["results"] = {
  verdict: SimulationVerdict.SUCCESS,
  reasoning: "All criteria met",
  metCriteria: ["Refunds the duplicate"],
  unmetCriteria: [],
};

type TargetType = NonNullable<NonNullable<SimulationRunMetadata>["langwatch"]>["targetType"];

function buildRunState({
  status = ScenarioRunStatus.SUCCESS,
  hooks,
  targetType = "connected",
  results = PASSED,
  messages = [],
}: {
  status?: ScenarioRunStatus;
  hooks?: ScenarioRunHooks;
  targetType?: TargetType;
  results?: ScenarioRunData["results"];
  messages?: ScenarioRunData["messages"];
}): ScenarioRunData {
  return {
    scenarioId: "scenario_1",
    batchRunId: "batch_1",
    scenarioRunId: "run_1",
    name: "Refund a duplicate charge",
    status,
    metadata: {
      langwatch: {
        targetReferenceId: "agent_shop",
        targetType,
        ...(hooks ? { hooks } : {}),
      },
    },
    results,
    messages,
    timestamp: 1785177315009,
    durationInMs: 8400,
  };
}

const SETUP_OK: ScenarioHookResult = { status: "ok", durationMs: 400, state: { order_id: "42" } };

function isBefore(first: Element, second: Element): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function renderDrawer() {
  renderWithDesignSystem(<ScenarioRunDetailDrawer open={true} />);
}

describe("<ScenarioRunDetailDrawer/> setup and teardown", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    mocks.runState = null;
    mocks.runModalProps = null;
    vi.clearAllMocks();
  });

  describe("given a run whose setup failed", () => {
    /** @scenario "A run whose setup failed is not scored" */
    it("shows the setup error, Setup failed and Not scored, and no verdict", () => {
      mocks.runState = buildRunState({
        status: ScenarioRunStatus.ERROR,
        results: null,
        hooks: {
          setup: { status: "failed", durationMs: 300, error: "KeyError: customer_id" },
          teardown: { status: "ok", durationMs: 200 },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-setup");
      expect(band).toHaveTextContent("KeyError: customer_id");
      expect(screen.getByText("Setup failed")).toBeInTheDocument();
      expect(screen.getByText("Not scored")).toBeInTheDocument();
      expect(screen.getByTestId("run-not-scored")).toBeInTheDocument();
      expect(screen.queryByTestId("scenario-no-response")).toBeNull();
    });
  });

  describe("given a run whose setup timed out", () => {
    /** @scenario "A run whose setup timed out is not scored" */
    it("shows Setup timed out with the timeout error", () => {
      mocks.runState = buildRunState({
        status: ScenarioRunStatus.ERROR,
        results: null,
        hooks: {
          setup: {
            status: "timed_out",
            durationMs: 60_000,
            state: { customer_id: "cus_1" },
            error: "Connected agent call timed out after 60000ms",
          },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-setup");
      expect(band).toHaveTextContent("timed out 60.0s");
      expect(band).toHaveTextContent("Connected agent call timed out after 60000ms");
      expect(within(band).getByTestId("hook-setup-state")).toHaveTextContent("cus_1");
      expect(screen.getByText("Setup timed out")).toBeInTheDocument();
      expect(screen.getByText("Not scored")).toBeInTheDocument();
    });
  });

  describe("given a passing run whose teardown failed", () => {
    /**
     * @scenario "A failed teardown leaves a passing verdict passing"
     * @scenario "A failed teardown shows the state it was given and a warning"
     */
    it("keeps the verdict and shows the error, the state it was given and the warning", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          teardown: {
            status: "failed",
            durationMs: 3100,
            state: { order_id: "order 42" },
            error: "RuntimeError: order locked",
          },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-teardown");
      expect(band).toHaveTextContent("RuntimeError: order locked");
      expect(within(band).getByTestId("hook-teardown-state")).toHaveTextContent("order 42");
      expect(band).toHaveTextContent("Test data may be left behind.");
      expect(screen.getByText("Teardown failed")).toBeInTheDocument();
      expect(screen.queryByText("Not scored")).toBeNull();
    });
  });

  describe("given a teardown that timed out", () => {
    /** @scenario "A teardown that times out counts as failed" */
    it("reads as a failed teardown with the timeout error", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          teardown: {
            status: "timed_out",
            durationMs: 60_000,
            state: { order_id: "42" },
            error: "Connected agent call timed out after 60000ms",
          },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-teardown");
      expect(band).toHaveTextContent("failed 60.0s");
      expect(band).toHaveTextContent("Connected agent call timed out after 60000ms");
      expect(screen.getByText("Teardown failed")).toBeInTheDocument();
      expect(screen.queryByText(/timed out 60/)).toBeNull();
    });
  });

  describe("given a teardown that returned an object", () => {
    /** @scenario "A teardown's returned object is shown on the run" */
    it("shows it as returned by teardown", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          teardown: { status: "ok", durationMs: 200, returned: { deleted: 3 } },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-teardown");
      expect(band).toHaveTextContent("Returned by teardown");
      expect(within(band).getByTestId("hook-teardown-returned")).toHaveTextContent('"deleted": 3');
    });
  });

  describe("given a setup that returned changes and a state", () => {
    /** @scenario "The run shows what setup changed, with the handoff state collapsed" */
    it("lists the changes once and keeps the state collapsed until it is opened", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({
        hooks: {
          setup: {
            status: "ok",
            durationMs: 400,
            state: { account: { id: "acct_42" } },
            changes: ["Created account acct_42", "Added order ord_7"],
          },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-setup");
      const changes = within(band).getAllByRole("listitem");
      expect(changes.map((item) => item.textContent)).toEqual([
        "Created account acct_42",
        "Added order ord_7",
      ]);
      expect(within(band).queryByTestId("hook-created")).toBeNull();
      expect(within(band).queryByTestId("hook-setup-state")).toBeNull();
      expect(within(band).queryByTestId("hook-setup-asks-for-changes")).toBeNull();

      await user.click(within(band).getByRole("button", { name: /Handoff state/ }));

      expect(await within(band).findByTestId("hook-setup-state")).toHaveTextContent("acct_42");
    });
  });

  describe("given a setup that returned a state and no changes", () => {
    /** @scenario "A setup that returns no changes shows its state and a hint to return changes" */
    it("asks for changes first, then shows the state under Handoff state", () => {
      mocks.runState = buildRunState({
        hooks: { setup: { status: "ok", durationMs: 400, state: { accountId: "acct_42" } } },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-setup");
      const note = within(band).getByTestId("hook-setup-asks-for-changes");
      const state = within(band).getByTestId("hook-setup-state");
      expect(note).toHaveTextContent(
        "Setup returned no changes, so the judge and the simulated user read this state.",
      );
      expect(isBefore(note, state)).toBe(true);
      expect(state).toHaveTextContent("acct_42");
      expect(band).toHaveTextContent("Handoff state");
      expect(band).not.toHaveTextContent("State at start");
    });
  });

  describe("given a setup that returned an empty list of changes and no state", () => {
    /** @scenario "A setup that returns an empty list of changes says so" */
    it("says setup reported no changes", () => {
      mocks.runState = buildRunState({
        hooks: { setup: { status: "ok", durationMs: 400, changes: [] } },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-setup");
      expect(band).toHaveTextContent("Setup reported no changes.");
      expect(band).not.toHaveTextContent("No state returned.");
    });
  });

  describe("given a teardown that returned changes and another field", () => {
    /** @scenario "A teardown's changes are shown on the run" */
    it("lists the changes first, above what else teardown returned", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          teardown: {
            status: "ok",
            durationMs: 200,
            changes: ["Deleted account acct_42"],
            returned: { deleted: 1 },
          },
        },
      });

      renderDrawer();

      const band = screen.getByTestId("hook-band-teardown");
      const changes = within(band).getByTestId("hook-teardown-changes");
      const summary = within(band).getByTestId("hook-teardown-summary");
      const returned = within(band).getByTestId("hook-teardown-returned");
      expect(changes).toHaveTextContent("Deleted account acct_42");
      expect(isBefore(changes, summary)).toBe(true);
      expect(isBefore(summary, returned)).toBe(true);
    });
  });

  describe("given a run whose call block reported changes on its turns", () => {
    /**
     * @scenario "A call block's changes show under their turn"
     * @scenario "Call block changes over the cap are dropped and marked"
     */
    it("passes the turns' changes and the over-cap mark to the conversation", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          calls: [{ turn: 0, changes: ["Refunded order ord_7"] }],
          callsTooLarge: true,
        },
        messages: [
          { id: "m1", role: "user", content: "Refund my order" },
          { id: "m2", role: "assistant", content: "Refunded." },
        ],
      });

      renderDrawer();

      expect(screen.getByText("Refunded.").nextElementSibling).toHaveTextContent(
        "Refunded order ord_7",
      );
      expect(screen.getByTestId("turn-changes-too-large")).toBeInTheDocument();
    });
  });

  describe("given a teardown that did not run because the agent went offline", () => {
    /** @scenario 'A teardown that did not happen by accident reads "Teardown not run"' */
    it("reads Teardown not run, never Teardown skipped", () => {
      mocks.runState = buildRunState({
        hooks: {
          setup: SETUP_OK,
          teardown: { status: "not_run", durationMs: 0, error: "No instance answered" },
        },
      });

      renderDrawer();

      expect(screen.getByText("Teardown not run")).toBeInTheDocument();
      expect(screen.queryByText("Teardown skipped")).toBeNull();
      expect(screen.getByTestId("hook-band-teardown")).toHaveTextContent(
        "Test data may be left behind.",
      );
    });
  });

  describe("given a connector run refused before any block ran", () => {
    /** @scenario "A refused connector run shows only the refusal as a failure" */
    it("reads Setup failed with the refusal, and teardown's reason as a note with no warning", () => {
      mocks.runState = buildRunState({
        status: ScenarioRunStatus.ERROR,
        results: null,
        targetType: "connector",
        hooks: {
          setup: {
            status: "failed",
            durationMs: 0,
            error: "Connector steps are not released for this project yet.",
          },
          teardown: {
            status: "not_run",
            durationMs: 0,
            error: "The connector was refused before any block ran, so teardown did not run.",
            refused: true,
          },
        },
      });

      renderDrawer();

      expect(screen.getByText("Setup failed")).toBeInTheDocument();
      expect(
        within(screen.getByTestId("hook-band-setup")).getByTestId("hook-error"),
      ).toHaveTextContent("Connector steps are not released for this project yet.");
      const teardown = screen.getByTestId("hook-band-teardown");
      expect(teardown).toHaveTextContent("The connector was refused before any block ran");
      expect(within(teardown).queryByTestId("hook-error")).toBeNull();
      expect(teardown).not.toHaveTextContent("Test data may be left behind.");
    });
  });

  describe("given a setup that failed and a teardown that did not run because the agent went offline", () => {
    /** @scenario "A failed setup followed by a teardown that did not run still warns" */
    it("marks teardown not run and warns that test data may be left behind", () => {
      mocks.runState = buildRunState({
        status: ScenarioRunStatus.ERROR,
        results: null,
        hooks: {
          setup: { status: "failed", durationMs: 300, error: "Order service answered 500" },
          teardown: { status: "not_run", durationMs: 0, error: "No instance answered" },
        },
      });

      renderDrawer();

      const teardown = screen.getByTestId("hook-band-teardown");
      expect(teardown).toHaveTextContent("not run");
      expect(teardown).toHaveTextContent("Test data may be left behind.");
    });
  });

  describe("given a run that kept its data", () => {
    /** @scenario "Rerun and keep data skips teardown for that rerun" */
    it("reads Teardown skipped", () => {
      mocks.runState = buildRunState({
        hooks: { setup: SETUP_OK, teardown: { status: "skipped", durationMs: 0 } },
      });

      renderDrawer();

      expect(screen.getByText("Teardown skipped")).toBeInTheDocument();
    });
  });

  describe("given a run on an agent with a teardown", () => {
    /** @scenario "Rerun and keep data skips teardown for that rerun" */
    it("reruns against the same agent with keep data from the actions menu", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({
        hooks: { setup: SETUP_OK, teardown: { status: "ok", durationMs: 200 } },
      });
      mocks.runScenario.mockResolvedValue(undefined);

      renderDrawer();
      await user.click(screen.getByRole("button", { name: "More actions" }));
      await user.click(await screen.findByText("Rerun and keep data"));

      expect(mocks.runScenario).toHaveBeenCalledWith({
        scenarioId: "scenario_1",
        target: { type: "connected", id: "agent_shop" },
        keepData: true,
      });
    });
  });

  describe("given a finished run on an agent that declares no hooks", () => {
    /**
     * @scenario 'An agent with no hooks runs as today and is marked "No hooks"'
     * @scenario "HTTP and code agents never call hooks"
     */
    it("marks the run No hooks and offers no keep-data rerun", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({ targetType: "http" });

      renderDrawer();

      expect(screen.getByTestId("hook-band-none")).toHaveTextContent("No hooks");
      expect(screen.queryByTestId("hook-band-teardown")).toBeNull();
      const more = screen.queryByRole("button", { name: "More actions" });
      if (more) await user.click(more);
      expect(screen.queryByText("Rerun and keep data")).toBeNull();
    });
  });

  describe("given a run on a connector agent with a teardown", () => {
    /** @scenario 'A connector run offers "Rerun and keep data"' */
    it("reruns against the same connector with keep data from the actions menu", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({
        targetType: "connector",
        hooks: { setup: SETUP_OK, teardown: { status: "ok", durationMs: 200 } },
      });
      mocks.runScenario.mockResolvedValue(undefined);

      renderDrawer();
      await user.click(screen.getByRole("button", { name: "More actions" }));
      await user.click(await screen.findByText("Rerun and keep data"));

      expect(mocks.runScenario).toHaveBeenCalledWith({
        scenarioId: "scenario_1",
        target: { type: "connector", id: "agent_shop" },
        keepData: true,
      });
    });
  });

  describe("given a finished run on a connected agent and no target remembered for the scenario", () => {
    /** @scenario "Running again from a run on any other agent type opens the modal with no target chosen" */
    it("opens the run modal with no target chosen", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({ targetType: "connected" });

      renderDrawer();
      await user.click(screen.getByRole("button", { name: "Run again" }));

      expect(mocks.runModalProps).toMatchObject({ open: true, initialTarget: null });
    });
  });

  describe("given a finished connector run and no target remembered for the scenario", () => {
    /** @scenario "Running again from a connector run offers the connector" */
    it("opens the run modal on the connector and runs against it", async () => {
      const user = userEvent.setup();
      mocks.runState = buildRunState({ targetType: "connector" });
      mocks.runScenario.mockResolvedValue(undefined);

      renderDrawer();
      await user.click(screen.getByRole("button", { name: "Run again" }));

      const connector = { type: "connector", id: "agent_shop" };
      expect(mocks.runModalProps).toMatchObject({ open: true, initialTarget: connector });
      await act(async () => {
        mocks.runModalProps?.onRun(connector, false);
      });
      expect(mocks.runScenario).toHaveBeenCalledWith({
        scenarioId: "scenario_1",
        target: connector,
      });
    });
  });

  describe("given a finished run whose target type is unknown", () => {
    /** @scenario 'A run with no known target type offers no "Rerun and keep data" and is not marked "No hooks"' */
    it("shows no No hooks mark and offers no keep-data rerun", async () => {
      const user = userEvent.setup();
      const run = buildRunState({});
      delete run.metadata?.langwatch?.targetType;
      mocks.runState = run;

      renderDrawer();

      expect(screen.queryByTestId("hook-band-none")).toBeNull();
      const more = screen.queryByRole("button", { name: "More actions" });
      if (more) await user.click(more);
      expect(screen.queryByText("Rerun and keep data")).toBeNull();
    });
  });

  describe("given a run against a prompt", () => {
    it("shows no hook band at all", () => {
      mocks.runState = buildRunState({ targetType: "prompt" });

      renderDrawer();

      expect(screen.queryByTestId("hook-band-none")).toBeNull();
      expect(screen.queryByTestId("hook-band-setup")).toBeNull();
    });
  });
});
