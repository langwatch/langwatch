/**
 * @vitest-environment jsdom
 * @see specs/suites/suite-workflow.feature - "Create / Edit Run Plan"
 * @see specs/suites/suite-model-selection.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SimulationSuite } from "../../../../behavior/scenario-api.ts";
import { SuiteFormDrawer } from "../suite-form-drawer.tsx";

// -- Mock data --

const mockScenarios = [
  { id: "scen_1", name: "Angry refund request", labels: ["billing"] },
  { id: "scen_2", name: "Policy violation", labels: ["safety"] },
  { id: "scen_3", name: "Happy path checkout", labels: ["billing"] },
];

const mockAgents = [
  {
    id: "agent_1",
    name: "Prod Agent",
    type: "http",
    config: {},
    workflowId: null,
    projectId: "proj_1",
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
];

const mockPrompts = [
  {
    id: "prompt_1",
    name: "Test Prompt",
    handle: "test-prompt",
  },
];

// -- Hoisted mocks --

const mocks = vi.hoisted(() => ({
  mockCreateMutate: vi.fn(),
  mockUpdateMutate: vi.fn(),
  mockRunMutate: vi.fn(),
  mockDrawerOpen: vi.fn(() => true),
  mockOpenDrawer: vi.fn(),
  mockDrawerParams: {} as Record<string, string | undefined>,
  mockGetByIdData: null as SimulationSuite | null,
}));

// The judge picker asks the judge preview flag; off in this suite.
vi.mock("@langwatch/feature-flag-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));
vi.mock("../../../../behavior/scenario-api.ts", () => ({
  api: {
    agents: {
      getAll: {
        useQuery: vi.fn(() => ({ data: mockAgents })),
      },
    },
    suites: {
      create: {
        useMutation: vi.fn(() => ({
          mutate: (...args: unknown[]) => {
            mocks.mockCreateMutate(...args);
          },
          isPending: false,
        })),
      },
      update: {
        useMutation: vi.fn(() => ({
          mutate: (...args: unknown[]) => {
            mocks.mockUpdateMutate(...args);
          },
          isPending: false,
        })),
      },
      run: {
        useMutation: vi.fn(() => ({
          mutate: mocks.mockRunMutate,
          isPending: false,
        })),
      },
      getById: {
        useQuery: vi.fn(() => ({ data: mocks.mockGetByIdData })),
      },
      resolveArchivedNames: {
        useQuery: vi.fn(() => ({ data: undefined })),
      },
      testSuites: {
        getAll: {
          useQuery: vi.fn(() => ({ data: [] })),
        },
      },
    },
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: vi.fn(() => ({
          data: [{ provider: "openai", enabled: true, customModels: [] }],
        })),
      },
      getResolvedDefault: {
        useQuery: vi.fn(() => ({ data: { model: "openai/gpt-5-mini" } })),
      },
    },
    useUtils: vi.fn(() => ({
      suites: {
        getAll: { invalidate: vi.fn() },
        getById: { invalidate: vi.fn() },
      },
    })),
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    useUtils: vi.fn(() => ({
      suites: {
        getAll: { invalidate: vi.fn() },
        getById: { invalidate: vi.fn() },
      },
    })),
    prompts: {
      getAllPromptsForProject: {
        useQuery: vi.fn(() => ({ data: mockPrompts })),
      },
    },
  },
}));

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    useUtils: () => ({
      scenarios: {
        getSuiteRunData: { invalidate: vi.fn() },
        getExternalSetSummaries: { invalidate: vi.fn() },
      },
    }),
    scenarios: {
      getAll: {
        useQuery: vi.fn(() => ({ data: mockScenarios })),
      },
    },
  },
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: vi.fn(() => ({
    project: { id: "proj_1", slug: "test-project" },
    organization: { id: "org_1" },
  })),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: vi.fn(() => ({
    openDrawer: mocks.mockOpenDrawer,
    closeDrawer: vi.fn(),
    drawerOpen: mocks.mockDrawerOpen,
  })),
  useDrawerParams: vi.fn(() => mocks.mockDrawerParams),
  getFlowCallbacks: vi.fn(() => undefined),
}));

vi.mock("@langwatch/design-system/toaster", () => ({
  toaster: { create: vi.fn() },
}));

vi.mock("../../scenarios/scenario-form-drawer.tsx", () => ({
  ScenarioFormDrawer: ({ open, onClose }: { open?: boolean; onClose?: () => void }) =>
    open ? (
      <div data-testid="scenario-editor-child-drawer">
        <span>Create scenario</span>
        <button onClick={onClose}>Close Scenario Editor</button>
      </div>
    ) : null,
}));

function makeSuiteConfig(overrides: Partial<SimulationSuite> = {}): SimulationSuite {
  return {
    id: "suite_1",
    projectId: "proj_1",
    name: "My Suite",
    slug: "my-suite",
    kind: "run_plan",
    fields: null,
    evaluators: null,
    scope: null,
    description: "A test suite",
    scenarioIds: ["scen_1", "scen_2"],
    targets: [{ type: "http", referenceId: "agent_1" }],
    repeatCount: 1,
    labels: ["regression"],
    simulatorModel: null,
    judgeModel: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as SimulationSuite;
}

describe("<SuiteFormDrawer/>", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    mocks.mockCreateMutate.mockClear();
    mocks.mockUpdateMutate.mockClear();
    mocks.mockRunMutate.mockClear();
    mocks.mockOpenDrawer.mockClear();
    // Default: drawer is open, no suiteId (create mode), no suite data
    mocks.mockDrawerOpen.mockReturnValue(true);
    mocks.mockDrawerParams = {};
    mocks.mockGetByIdData = null;
  });

  describe("given the drawer is open in create mode", () => {
    /** @scenario 'Form drawer title reads "New run plan" for creation' */
    /** @scenario 'Form placeholder uses "Run Plan" terminology' */
    it("displays the 'New Run Plan' title", () => {
      renderWithDesignSystem(<SuiteFormDrawer />);

      expect(screen.getByText("New run plan")).toBeInTheDocument();
    });

    it("renders fields for Name, Description, Scenarios, and Targets", () => {
      renderWithDesignSystem(<SuiteFormDrawer />);

      expect(screen.getByPlaceholderText("e.g., Critical Path Run Plan")).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText("Core journeys that must pass before deploy"),
      ).toBeInTheDocument();
      expect(screen.getByText(/^Scenarios/)).toBeInTheDocument();
      expect(screen.getByText(/^Target\(s\)/)).toBeInTheDocument();
    });

    it("renders Save and Run Now buttons", () => {
      renderWithDesignSystem(<SuiteFormDrawer />);

      expect(screen.getByRole("button", { name: /^Save$/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Run now/i })).toBeInTheDocument();
    });

    /** @scenario "The run plan drawer exposes simulator and judge model fields" */
    it("exposes user-simulator and judge model fields", () => {
      renderWithDesignSystem(<SuiteFormDrawer />);

      expect(screen.getByText("Models")).toBeInTheDocument();
      expect(screen.getByText("User simulator")).toBeInTheDocument();
      expect(screen.getByText("Judge")).toBeInTheDocument();
    });

    describe("when Save is clicked with an empty name", () => {
      it("shows a name validation error", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        const saveButton = screen.getByRole("button", { name: /Save/i });
        await user.click(saveButton);

        expect(screen.getByText("Name is required")).toBeInTheDocument();
      });
    });

    describe("when Save is clicked with a name but no scenarios selected", () => {
      it("shows a scenarios validation error", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        // Type a name
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "Test Suite");

        const saveButton = screen.getByRole("button", { name: /Save/i });
        await user.click(saveButton);

        expect(screen.getByText("At least one scenario is required")).toBeInTheDocument();
      });
    });

    describe("when Save is clicked with a name but no targets selected", () => {
      it("shows a targets validation error", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        // Type a name
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "Test Suite");

        // Select a scenario by clicking its checkbox
        const checkboxes = screen.getAllByRole("checkbox");
        await user.click(checkboxes[0]!);

        const saveButton = screen.getByRole("button", { name: /Save/i });
        await user.click(saveButton);

        expect(screen.getByText("At least one target is required")).toBeInTheDocument();
      });
    });

    describe("when typing in the name field after validation errors are shown", () => {
      it("clears the name error but keeps scenario and target errors", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        // Click Save with all fields empty to trigger all validation errors
        const saveButton = screen.getByRole("button", { name: /^Save$/i });
        await user.click(saveButton);

        // All three errors visible
        expect(screen.getByText("Name is required")).toBeInTheDocument();
        expect(screen.getByText("At least one scenario is required")).toBeInTheDocument();
        expect(screen.getByText("At least one target is required")).toBeInTheDocument();

        // Type in the name field
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "My Suite");

        // Name error is gone
        expect(screen.queryByText("Name is required")).not.toBeInTheDocument();

        // Other errors persist
        expect(screen.getByText("At least one scenario is required")).toBeInTheDocument();
        expect(screen.getByText("At least one target is required")).toBeInTheDocument();
      });
    });
  });

  describe("given the drawer is open in edit mode", () => {
    beforeEach(() => {
      mocks.mockDrawerParams = { suiteId: "suite_1" };
    });

    describe("when the drawer opens with a suite", () => {
      it("pre-populates the name field", () => {
        mocks.mockGetByIdData = makeSuiteConfig({ name: "Regression Suite" });

        renderWithDesignSystem(<SuiteFormDrawer />);

        const nameInput = screen.getByPlaceholderText(
          "e.g., Critical Path Run Plan",
        ) as HTMLInputElement;
        expect(nameInput.value).toBe("Regression Suite");
      });

      it("pre-populates the description field", () => {
        mocks.mockGetByIdData = makeSuiteConfig({
          description: "Runs every deploy",
        });

        renderWithDesignSystem(<SuiteFormDrawer />);

        const descInput = screen.getByPlaceholderText(
          "Core journeys that must pass before deploy",
        ) as HTMLTextAreaElement;
        expect(descInput.value).toBe("Runs every deploy");
      });

      /** @scenario 'Form drawer title reads "Edit run plan" for editing' */
      it("displays the Edit Run Plan title", () => {
        mocks.mockGetByIdData = makeSuiteConfig();

        renderWithDesignSystem(<SuiteFormDrawer />);

        expect(screen.getByText("Edit run plan")).toBeInTheDocument();
      });
    });
  });

  describe("given a run plan saved with a judge trace wait", () => {
    beforeEach(() => {
      mocks.mockDrawerParams = { suiteId: "suite_1" };
      mocks.mockGetByIdData = makeSuiteConfig({
        traceQuietPeriodMs: 12_000,
        traceWaitTimeoutMs: null,
      });
    });

    /** @scenario "The judge settings show the trace wait inputs in seconds" */
    it("opens the advanced judge settings on the stored values, in seconds", () => {
      renderWithDesignSystem(<SuiteFormDrawer />);

      expect((screen.getByLabelText("Quiet period") as HTMLInputElement).value).toBe("12");
      const wait = screen.getByLabelText("Max trace wait") as HTMLInputElement;
      expect(wait.value).toBe("");
      expect(wait.placeholder).toBe("30");
    });

    describe("when the max trace wait is set to 90 seconds and saved", () => {
      it("sends both settings in milliseconds", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        await user.type(screen.getByLabelText("Max trace wait"), "90");
        await user.click(screen.getByRole("button", { name: /^Save$/i }));

        expect(mocks.mockUpdateMutate).toHaveBeenCalledTimes(1);
        const payload = mocks.mockUpdateMutate.mock.calls[0]![0];
        expect(payload.traceQuietPeriodMs).toBe(12_000);
        expect(payload.traceWaitTimeoutMs).toBe(90_000);
      });
    });

    describe("when the quiet period is cleared and saved", () => {
      it("sends it as unset", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        await user.clear(screen.getByLabelText("Quiet period"));
        await user.click(screen.getByRole("button", { name: /^Save$/i }));

        const payload = mocks.mockUpdateMutate.mock.calls[0]![0];
        expect(payload.traceQuietPeriodMs).toBeNull();
        expect(payload.traceWaitTimeoutMs).toBeNull();
      });
    });

    describe("when the quiet period is out of range", () => {
      it("refuses the save and says why under the input", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        const quiet = screen.getByLabelText("Quiet period");
        await user.clear(quiet);
        await user.type(quiet, "61");
        await user.click(screen.getByRole("button", { name: /^Save$/i }));

        expect(mocks.mockUpdateMutate).not.toHaveBeenCalled();
        expect(
          screen.getByText("Quiet period must be between 0 and 60 seconds"),
        ).toBeInTheDocument();
      });
    });
  });

  describe("given a run plan that runs everything at once", () => {
    beforeEach(() => {
      mocks.mockDrawerParams = { suiteId: "suite_1" };
      mocks.mockGetByIdData = makeSuiteConfig();
    });

    describe("when a max parallel runs is typed and saved", () => {
      /** @scenario "The run plan form sets the most runs in flight" */
      it("explains the field and sends the number on with the plan", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        await user.click(screen.getByText("Execution options"));
        const field = screen.getByRole("spinbutton", { name: "Max parallel runs" });
        expect(field).toHaveValue(null);
        expect(field).toHaveAccessibleDescription(
          "Leave empty to run every scenario at once. 1 runs them one at a time, for scenarios that share test data.",
        );

        await user.type(field, "2");
        await user.click(screen.getByRole("button", { name: /^Save$/i }));

        expect(mocks.mockUpdateMutate).toHaveBeenCalledTimes(1);
        expect(mocks.mockUpdateMutate.mock.calls[0]![0].maxParallel).toBe(2);
      });
    });
  });

  describe("given a run plan saved to run one at a time", () => {
    beforeEach(() => {
      mocks.mockDrawerParams = { suiteId: "suite_1" };
      mocks.mockGetByIdData = makeSuiteConfig({ maxParallel: 1 });
    });

    /** @scenario "The run plan form sets the most runs in flight" */
    it("opens on the stored limit", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<SuiteFormDrawer />);

      await user.click(screen.getByText("Execution options"));

      expect(screen.getByRole("spinbutton", { name: "Max parallel runs" })).toHaveValue(1);
    });

    describe("when the field is cleared and saved", () => {
      /** @scenario "The run plan form sets the most runs in flight" */
      it("sends no limit", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        await user.click(screen.getByText("Execution options"));
        await user.clear(screen.getByRole("spinbutton", { name: "Max parallel runs" }));
        await user.click(screen.getByRole("button", { name: /^Save$/i }));

        expect(mocks.mockUpdateMutate).toHaveBeenCalledTimes(1);
        expect(mocks.mockUpdateMutate.mock.calls[0]![0].maxParallel).toBeNull();
      });
    });
  });

  describe("given a run plan saved to run one at a time and a limit typed that is not a whole number", () => {
    beforeEach(() => {
      mocks.mockDrawerParams = { suiteId: "suite_1" };
      mocks.mockGetByIdData = makeSuiteConfig({ maxParallel: 1 });
    });

    /** @scenario "A max parallel runs that is not a whole number holds the save" */
    it.each(["0", "-1", "1.5"])("refuses %s and says why under the field", async (typed) => {
      const user = userEvent.setup();
      renderWithDesignSystem(<SuiteFormDrawer />);

      await user.click(screen.getByText("Execution options"));
      const field = screen.getByRole("spinbutton", { name: "Max parallel runs" });
      await user.clear(field);
      await user.type(field, typed);
      await user.click(screen.getByRole("button", { name: /^Save$/i }));

      expect(mocks.mockUpdateMutate).not.toHaveBeenCalled();
      expect(field).toHaveValue(Number(typed));
      expect(field).toHaveAccessibleDescription(
        "Enter a whole number from 1 to 100, or leave it empty",
      );
    });

    /** @scenario "A max parallel runs that is not a whole number holds the save" */
    it("holds Run now the same way", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<SuiteFormDrawer />);

      await user.click(screen.getByText("Execution options"));
      const field = screen.getByRole("spinbutton", { name: "Max parallel runs" });
      await user.clear(field);
      await user.type(field, "0");
      await user.click(screen.getByRole("button", { name: /Run now/i }));

      expect(mocks.mockUpdateMutate).not.toHaveBeenCalled();
    });
  });

  describe("given the scenario search box", () => {
    describe("when a search query is typed", () => {
      it("filters the visible scenarios", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        // All scenarios should be visible initially
        expect(screen.getByText("Angry refund request")).toBeInTheDocument();
        expect(screen.getByText("Policy violation")).toBeInTheDocument();
        expect(screen.getByText("Happy path checkout")).toBeInTheDocument();

        // Type search query
        const searchInput = screen.getByPlaceholderText("Search scenarios...");
        await user.type(searchInput, "Angry");

        // Only matching scenario visible
        expect(screen.getByText("Angry refund request")).toBeInTheDocument();
        expect(screen.queryByText("Policy violation")).not.toBeInTheDocument();
        expect(screen.queryByText("Happy path checkout")).not.toBeInTheDocument();
      });
    });
  });

  describe("given the repeat count is changed", () => {
    describe("when the user sets repeat count to 3 and saves a valid form", () => {
      it("passes repeatCount as a number to the create mutation", async () => {
        const user = userEvent.setup();

        renderWithDesignSystem(<SuiteFormDrawer />);

        // Fill in required fields
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "Test Suite");

        // Select a scenario
        const checkboxes = screen.getAllByRole("checkbox");
        await user.click(checkboxes[0]!);

        // Select a target (agents appear after scenarios)
        const targetCheckboxes = screen.getAllByRole("checkbox");
        // Find the target checkbox - agents/prompts are listed after scenarios
        // Scenarios: scen_1, scen_2, scen_3 (3 checkboxes)
        // Targets: agent_1, prompt_1 (2 checkboxes)
        await user.click(targetCheckboxes[3]!); // First target

        // Open execution options and change repeat count
        const executionOptionsTrigger = screen.getByText("Execution options");
        await user.click(executionOptionsTrigger);

        const repeatInput = screen.getByDisplayValue("1") as HTMLInputElement;
        await user.clear(repeatInput);
        await user.type(repeatInput, "3");

        // Save
        const saveButton = screen.getByRole("button", { name: /^Save$/i });
        await user.click(saveButton);

        expect(mocks.mockCreateMutate).toHaveBeenCalledTimes(1);
        const payload = mocks.mockCreateMutate.mock.calls[0]![0];
        expect(payload.repeatCount).toBe(3);
        expect(typeof payload.repeatCount).toBe("number");
      });
    });
  });

  describe("given the drawer registry decides visibility", () => {
    describe("when drawerOpen returns true", () => {
      it("renders the drawer shell", () => {
        renderWithDesignSystem(<SuiteFormDrawer />);

        expect(screen.getByRole("dialog", { name: /run plan/i })).toBeInTheDocument();
      });
    });

    describe("when drawerOpen returns false", () => {
      it("does not render drawer content", () => {
        mocks.mockDrawerOpen.mockReturnValue(false);

        renderWithDesignSystem(<SuiteFormDrawer />);

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
    });
  });

  describe("given the suite editor is open", () => {
    describe("when 'Add Scenario' is clicked", () => {
      let user: ReturnType<typeof userEvent.setup>;

      beforeEach(() => {
        user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);
      });

      /** @scenario "A sub-flow is a navigation rather than a second overlay" */
      it("opens the scenario editor as a child drawer", async () => {
        await user.click(screen.getByRole("button", { name: "Add scenario" }));

        expect(screen.getByTestId("scenario-editor-child-drawer")).toBeInTheDocument();
      });

      it("keeps the suite editor mounted underneath", async () => {
        await user.click(screen.getByRole("button", { name: "Add scenario" }));

        // Parent suite editor content remains in the DOM
        expect(screen.getByPlaceholderText("e.g., Critical Path Run Plan")).toBeInTheDocument();
        expect(screen.getByText("Scenarios *")).toBeInTheDocument();
      });
    });

    describe("when the scenario editor child drawer is closed", () => {
      /** @scenario "Going back from a sub-flow returns to the drawer that opened it" */
      it("returns to suite editor with form state intact", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        // Enter a name to establish form state
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "My Suite");

        // Open scenario editor
        await user.click(screen.getByRole("button", { name: "Add scenario" }));
        expect(screen.getByTestId("scenario-editor-child-drawer")).toBeInTheDocument();

        // Close scenario editor (fireEvent bypasses pointer-events from parent mock)
        fireEvent.click(screen.getByText("Close Scenario Editor"));

        // Child drawer is gone
        expect(screen.queryByTestId("scenario-editor-child-drawer")).not.toBeInTheDocument();

        // Suite editor still shows form state
        const nameInputAfter = screen.getByPlaceholderText(
          "e.g., Critical Path Run Plan",
        ) as HTMLInputElement;
        expect(nameInputAfter.value).toBe("My Suite");
      });
    });

    describe("when 'Add Target' is clicked", () => {
      /** @scenario "A sub-flow is a navigation rather than a second overlay" */
      it("navigates to the agent HTTP editor drawer", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        await user.click(screen.getByRole("button", { name: "Add target" }));

        expect(mocks.mockOpenDrawer).toHaveBeenCalledWith("agentHttpEditor");
      });
    });

    describe("when the reader comes back from the agent HTTP editor", () => {
      beforeEach(async () => {
        const user = userEvent.setup();
        const first = renderWithDesignSystem(<SuiteFormDrawer />);
        await user.type(screen.getByPlaceholderText("e.g., Critical Path Run Plan"), "My Suite");
        await user.click(screen.getByRole("button", { name: "Add target" }));
        first.unmount();
      });

      /** @scenario "Going back from a sub-flow returns to the drawer that opened it" */
      it("returns to the suite editor with the plan it was holding", () => {
        renderWithDesignSystem(<SuiteFormDrawer />);

        const nameInputAfter = screen.getByPlaceholderText(
          "e.g., Critical Path Run Plan",
        ) as HTMLInputElement;
        expect(nameInputAfter.value).toBe("My Suite");
      });

      it("hands the held plan back once, so a later fresh open starts empty", () => {
        renderWithDesignSystem(<SuiteFormDrawer />).unmount();

        renderWithDesignSystem(<SuiteFormDrawer />);

        const nameInput = screen.getByPlaceholderText(
          "e.g., Critical Path Run Plan",
        ) as HTMLInputElement;
        expect(nameInput.value).toBe("");
      });
    });

    describe("when form state is entered before opening a child drawer", () => {
      /** @scenario "The caller's unsaved work survives the walk into a sub-flow and back" */
      it("preserves suite name and scenario selections through a child drawer round-trip", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<SuiteFormDrawer />);

        // Fill in name
        const nameInput = screen.getByPlaceholderText("e.g., Critical Path Run Plan");
        await user.type(nameInput, "My Suite");

        // Select a scenario
        await user.click(screen.getAllByRole("checkbox")[0]!);

        // Open and close scenario editor
        await user.click(screen.getByRole("button", { name: "Add scenario" }));
        fireEvent.click(screen.getByText("Close Scenario Editor"));

        // Verify form state is preserved (re-query to avoid stale node references)
        const nameInputAfter = screen.getByPlaceholderText(
          "e.g., Critical Path Run Plan",
        ) as HTMLInputElement;
        expect(nameInputAfter.value).toBe("My Suite");
        const scenarioCheckboxAfter = screen.getAllByRole("checkbox")[0] as HTMLInputElement;
        expect(scenarioCheckboxAfter).toBeChecked();
      });
    });
  });
});
