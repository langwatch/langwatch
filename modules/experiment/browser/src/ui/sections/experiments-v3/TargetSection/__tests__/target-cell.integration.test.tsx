/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EvaluatorConfig, TargetConfig } from "../../../../../model/experiments-v3/types.ts";
import type { CellFeedback, FeedbackEntry } from "../../../../../model/result-feedback.ts";
import { TargetCellContent } from "../target-cell.tsx";

// Drawer + flow-callback mocks must be vi.hoisted so the vi.mock factory can
// reference them (vi.mock is hoisted above imports).
const { mockOpenDrawer, mockSetFlowCallbacks } = vi.hoisted(() => ({
  mockOpenDrawer: vi.fn(),
  mockSetFlowCallbacks: vi.fn(),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    openDrawer: mockOpenDrawer,
  }),
  setFlowCallbacks: mockSetFlowCallbacks,
}));

// TraceIdPeek pulls in useFeatureFlag → tRPC, which has no withTRPC wrapper here.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

// Mutable state for the store mock — each test seeds what the component will
// read. `useEvaluationsV3Store` accepts a selector, so the mock must too.
type StoreMockState = {
  evaluators: EvaluatorConfig[];
  activeDatasetId: string;
  datasets: {
    id: string;
    name: string;
    columns: { id: string; name: string; type: string }[];
  }[];
  removeEvaluator: ReturnType<typeof vi.fn>;
  updateEvaluator: ReturnType<typeof vi.fn>;
  setEvaluatorMapping: ReturnType<typeof vi.fn>;
  removeEvaluatorMapping: ReturnType<typeof vi.fn>;
};

const storeMockState: StoreMockState = {
  evaluators: [],
  activeDatasetId: "dataset-1",
  datasets: [],
  removeEvaluator: vi.fn(),
  updateEvaluator: vi.fn(),
  setEvaluatorMapping: vi.fn(),
  removeEvaluatorMapping: vi.fn(),
};

const resetStoreMock = () => {
  storeMockState.evaluators = [];
  storeMockState.activeDatasetId = "dataset-1";
  storeMockState.datasets = [];
  storeMockState.removeEvaluator = vi.fn();
  storeMockState.updateEvaluator = vi.fn();
  storeMockState.setEvaluatorMapping = vi.fn();
  storeMockState.removeEvaluatorMapping = vi.fn();
};

vi.mock("../../../../../behavior/experiments-v3/use-evaluations-v3-store.ts", () => ({
  useEvaluationsV3Store: (selector?: (state: StoreMockState) => unknown) =>
    selector ? selector(storeMockState) : storeMockState,
}));

// Mock mappingValidation so we control which evaluators flag as
// hasMissingMappings without touching the real DSL logic.
vi.mock("@langwatch/experiment-contract/mapping-validation", () => ({
  evaluatorMappingGaps: vi.fn(() => ({ isValid: true, missingMappings: [] })),
}));

// Replace the chip with a minimal stub that exposes onEdit as a plain button.
// The real chip wraps onEdit behind a Chakra Menu, which needs user-event
// gymnastics to open — and the chip has its own test file covering that.
// Here we only care that TargetCell wires the chip's onEdit to the correct
// drawer + flowCallbacks payload.
vi.mock("../evaluator-chip.tsx", () => ({
  EvaluatorChip: ({ evaluator, onEdit }: { evaluator: { id: string }; onEdit: () => void }) => (
    <button type="button" data-testid={`evaluator-chip-stub-${evaluator.id}`} onClick={onEdit}>
      chip:{evaluator.id}
    </button>
  ),
}));

// Mock name hooks to avoid tRPC queries
vi.mock("../../../../../behavior/experiments-v3/use-target-name.ts", () => {
  const useTargetName = (_target: { id: string }) => "Test Target";
  return {
    useTargetName,
    // Batched variant lookup used by the comparison scoreboard.
    useTargetNames: (targets: ({ id: string } | undefined)[]) =>
      targets.map((target) => (target ? useTargetName(target) : "")),
  };
});
vi.mock("../../../../../behavior/experiments-v3/use-evaluator-name.ts", () => ({
  useEvaluatorName: () => "Exact Match",
  useEvaluatorNames: () => new Map(),
  useCodeEvaluatorIds: () => new Set(),
}));

const createTarget = (overrides: Partial<TargetConfig> = {}): TargetConfig => ({
  id: "target-1",
  type: "prompt",
  inputs: [{ identifier: "input", type: "str" }],
  outputs: [{ identifier: "output", type: "str" }],
  mappings: {},
  ...overrides,
});

// Helper to generate long text
const generateLongText = (length: number): string => {
  return "A".repeat(length);
};

describe("TargetCellContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStoreMock();
  });

  afterEach(() => {
    cleanup();
  });

  describe("when the target is an evaluator", () => {
    it("renders the shared verdict summary", () => {
      renderWithDesignSystem(
        <TargetCellContent
          target={createTarget({ type: "evaluator" })}
          output={{
            output: { status: "processed", passed: false, score: 0, details: "Invalid JSON" },
          }}
          evaluatorResults={{}}
          row={0}
        />,
      );
      expect(screen.getByText("Failed")).toBeVisible();
      expect(screen.getByText("Score 0.00")).toBeVisible();
      expect(screen.getByText("Invalid JSON")).toBeVisible();
      expect(screen.getByRole("button", { name: "JSON" })).toBeVisible();
    });
  });

  describe("when rendering the trace link", () => {
    it("renders trace button when traceId is provided", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Test output"
          evaluatorResults={{}}
          row={0}
          traceId="trace_abc123"
        />,
      );

      const traceButton = screen.getByTestId("trace-link-target-1");
      expect(traceButton).toBeInTheDocument();
    });

    it("opens trace drawer when trace button is clicked", async () => {
      const user = (await import("@testing-library/user-event")).default.setup();
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Test output"
          evaluatorResults={{}}
          row={0}
          traceId="trace_abc123"
        />,
      );

      const traceButton = screen.getByTestId("trace-link-target-1");
      await user.click(traceButton);

      expect(mockOpenDrawer).toHaveBeenCalledWith("traceV2Details", {
        traceId: "trace_abc123",
      });
    });

    it("does not render trace button when traceId is null", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Test output"
          evaluatorResults={{}}
          row={0}
          traceId={null}
        />,
      );

      expect(screen.queryByTestId("trace-link-target-1")).not.toBeInTheDocument();
    });

    it("does not render trace button when traceId is undefined", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent target={target} output="Test output" evaluatorResults={{}} row={0} />,
      );

      expect(screen.queryByTestId("trace-link-target-1")).not.toBeInTheDocument();
    });
  });

  describe("when displaying output", () => {
    it("renders output text", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent target={target} output="Hello world" evaluatorResults={{}} row={0} />,
      );

      expect(screen.getByText("Hello world")).toBeInTheDocument();
    });

    it("renders 'No output yet' when output is empty", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent target={target} output={null} evaluatorResults={{}} row={0} />,
      );

      expect(screen.getByText("No output yet")).toBeInTheDocument();
    });

    it("renders loading skeleton when isLoading is true", () => {
      const target = createTarget();

      const { container } = renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output={null}
          evaluatorResults={{}}
          row={0}
          isLoading={true}
        />,
      );

      // Skeleton elements should be present
      expect(container.querySelector('[class*="skeleton"]')).toBeInTheDocument();
    });

    it("renders error message when error is provided", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output={null}
          evaluatorResults={{}}
          row={0}
          error="Something went wrong"
        />,
      );

      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    });

    /** @scenario "The cell says which evaluator had nothing to read" */
    it("names the evaluator and the fix when no input resolved", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output={null}
          evaluatorResults={{}}
          row={0}
          domainError={{
            code: "evaluator_no_inputs_resolved",
            kind: "evaluator_no_inputs_resolved",
            meta: { evaluatorName: "Answer Correctness" },
            traceId: undefined,
            spanId: undefined,
            fault: "customer",
            retryable: false,
            httpStatus: 400,
            reasons: [],
          }}
        />,
      );

      expect(screen.getByText(/This evaluator had nothing to read/)).toBeInTheDocument();
      expect(
        screen.getByText(/Map the fields of Answer Correctness in the evaluator settings/),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Check its configuration, then run again/)).not.toBeInTheDocument();
    });

    it("renders object output as JSON", () => {
      const target = createTarget();
      const objectOutput = { key: "value", nested: { foo: "bar" } };

      renderWithDesignSystem(
        <TargetCellContent target={target} output={objectOutput} evaluatorResults={{}} row={0} />,
      );

      // Should contain the JSON key
      expect(screen.getByText(/key/)).toBeInTheDocument();
      expect(screen.getByText(/value/)).toBeInTheDocument();
    });
  });

  describe("when truncating output", () => {
    it("truncates output at MAX_DISPLAY_CHARS and shows indicator", () => {
      const target = createTarget();
      // Generate text longer than MAX_DISPLAY_CHARS (10000)
      const longText = generateLongText(15000);

      renderWithDesignSystem(
        <TargetCellContent target={target} output={longText} evaluatorResults={{}} row={0} />,
      );

      // Should show truncated indicator
      expect(screen.getByText("(truncated)")).toBeInTheDocument();
    });

    it("does not show truncation indicator for short text", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent target={target} output="Short text" evaluatorResults={{}} row={0} />,
      );

      expect(screen.queryByText("(truncated)")).not.toBeInTheDocument();
    });
  });

  describe("given overflow, the fade effect appears", () => {
    it("renders output content in a container", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Some output text"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Output text should be present
      expect(screen.getByText("Some output text")).toBeInTheDocument();
    });

    it("renders text with pre-wrap whitespace for proper formatting", () => {
      const target = createTarget();
      const multilineText = "Line 1\nLine 2\nLine 3";

      renderWithDesignSystem(
        <TargetCellContent target={target} output={multilineText} evaluatorResults={{}} row={0} />,
      );

      // The text should be in the document (pre-wrap preserves newlines)
      expect(screen.getByText(/Line 1/)).toBeInTheDocument();
    });
  });

  describe("given the expanded output view", () => {
    // Mock getBoundingClientRect for positioning
    beforeEach(() => {
      Element.prototype.getBoundingClientRect = vi.fn(() => ({
        top: 100,
        left: 200,
        width: 300,
        height: 150,
        bottom: 250,
        right: 500,
        x: 200,
        y: 100,
        toJSON: () => {},
      }));
    });

    // Mock scrollHeight to simulate overflow
    const mockScrollHeight = (height: number) => {
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
        configurable: true,
        get: function () {
          return height;
        },
      });
    };

    it("shows expanded overlay when clicking on overflowing content", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      // Simulate overflow by mocking scrollHeight > max height (120)
      mockScrollHeight(200);

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is some content that would overflow"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Find and click the output text
      const outputText = screen.getByText(/This is some content/);
      await user.click(outputText);

      // Expanded view should appear - indicated by having 2 Add evaluator buttons
      await waitFor(() => {
        const addButtons = screen.getAllByTestId(`add-evaluator-button-${target.id}`);
        expect(addButtons.length).toBe(2);
      });
    });

    it("closes expanded view when clicking outside (backdrop)", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      mockScrollHeight(200);

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is some content that would overflow"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Open expanded view
      const outputText = screen.getByText(/This is some content/);
      await user.click(outputText);

      // Wait for expanded view to appear
      await waitFor(() => {
        const addButtons = screen.getAllByTestId(`add-evaluator-button-${target.id}`);
        expect(addButtons.length).toBe(2);
      });

      // Click the backdrop to dismiss
      const backdrop = screen.getByTestId("expanded-cell-backdrop");
      await user.click(backdrop);

      // Expanded view should close - only 1 Add evaluator button
      await waitFor(() => {
        const addButtons = screen.getAllByTestId(`add-evaluator-button-${target.id}`);
        expect(addButtons.length).toBe(1);
      });
    });

    // The backdrop covers the viewport and swallows every pointer event, so an
    // expanded cell that ignores Escape leaves the rest of the workbench dead
    // until the reader happens to click the backdrop.
    it("closes expanded view when pressing Escape", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      mockScrollHeight(200);

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is some content that would overflow"
          evaluatorResults={{}}
          row={0}
        />,
      );

      const outputText = screen.getByText(/This is some content/);
      await user.click(outputText);

      await waitFor(() => {
        expect(screen.getByTestId("expanded-cell-backdrop")).toBeInTheDocument();
      });

      await user.keyboard("{Escape}");

      await waitFor(() => {
        expect(screen.queryByTestId("expanded-cell-backdrop")).toBeNull();
      });
    });

    it("shows same content in expanded view as collapsed", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      mockScrollHeight(200);

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is some content that would overflow"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Open expanded view
      const outputText = screen.getByText(/This is some content/);
      await user.click(outputText);

      // The expanded overlay repeats the collapsed cell's own output text.
      await waitFor(() => {
        expect(screen.getAllByText(/This is some content that would overflow/)).toHaveLength(2);
      });
    });

    it("shows action buttons in expanded view", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      mockScrollHeight(200);

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Content that overflows"
          evaluatorResults={{}}
          row={0}
          traceId="trace_123"
          onRunCell={() => {}}
        />,
      );

      // Open expanded view
      const outputText = screen.getByText(/Content that overflows/);
      await user.click(outputText);

      // Should show run button and trace button in expanded view
      await waitFor(() => {
        // There should be 2 run buttons (collapsed + expanded)
        const runButtons = screen.getAllByTestId(`run-cell-${target.id}`);
        expect(runButtons.length).toBe(2);
      });
      // There should be 2 trace buttons (collapsed + expanded)
      const traceButtons = screen.getAllByTestId(`trace-link-${target.id}`);
      expect(traceButtons.length).toBe(2);
    });

    it("does not open expanded view when content does not overflow", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      // Mock scrollHeight less than max height (120)
      mockScrollHeight(50);

      renderWithDesignSystem(
        <TargetCellContent target={target} output="Short content" evaluatorResults={{}} row={0} />,
      );

      // Click the output text
      const outputText = screen.getByText(/Short content/);
      await user.click(outputText);

      // Expanded view should NOT appear (only 1 Add evaluator button)
      const addButtons = screen.getAllByTestId(`add-evaluator-button-${target.id}`);
      expect(addButtons.length).toBe(1);
    });
  });

  describe("given the fade overlay", () => {
    const mockScrollHeight = (height: number) => {
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
        configurable: true,
        get: function () {
          return height;
        },
      });
    };

    it("renders fade overlay when content overflows", () => {
      const target = createTarget();
      // Mock scrollHeight greater than max height (120)
      mockScrollHeight(200);

      const { container } = renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is content that would overflow the container"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Find the fade overlay element by class
      const fadeOverlay = container.querySelector(".cell-fade-overlay");
      expect(fadeOverlay).toBeInTheDocument();
    });

    it("does not render fade overlay when content fits", () => {
      const target = createTarget();
      // Mock scrollHeight less than max height
      mockScrollHeight(50);

      const { container } = renderWithDesignSystem(
        <TargetCellContent target={target} output="Short" evaluatorResults={{}} row={0} />,
      );

      // Fade overlay should not be present
      const fadeOverlay = container.querySelector(".cell-fade-overlay");
      expect(fadeOverlay).not.toBeInTheDocument();
    });

    it("fade overlay has gradient background style", () => {
      const target = createTarget();
      mockScrollHeight(200);

      const { container } = renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is content that would overflow"
          evaluatorResults={{}}
          row={0}
        />,
      );

      const fadeOverlay = container.querySelector(".cell-fade-overlay");
      expect(fadeOverlay).toBeInTheDocument();
      // The gradient is applied via CSS, so we just check it exists
    });

    it("clicking fade overlay opens expanded view", async () => {
      const user = userEvent.setup();
      const target = createTarget();
      mockScrollHeight(200);

      // Mock getBoundingClientRect
      Element.prototype.getBoundingClientRect = vi.fn(() => ({
        top: 100,
        left: 200,
        width: 300,
        height: 150,
        bottom: 250,
        right: 500,
        x: 200,
        y: 100,
        toJSON: () => {},
      }));

      const { container } = renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Content that overflows"
          evaluatorResults={{}}
          row={0}
        />,
      );

      // Click the fade overlay
      const fadeOverlay = container.querySelector(".cell-fade-overlay");
      expect(fadeOverlay).toBeInTheDocument();
      if (fadeOverlay) {
        await user.click(fadeOverlay);
      }

      // Expanded view should appear (2 Add evaluator buttons)
      await waitFor(() => {
        const addButtons = screen.getAllByTestId(`add-evaluator-button-${target.id}`);
        expect(addButtons.length).toBe(2);
      });
    });
  });

  describe("given a loading state (skeleton)", () => {
    it("shows skeleton when isLoading is true and no output", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output={undefined}
          evaluatorResults={{}}
          row={0}
          isLoading={true}
        />,
      );

      // Should show skeleton elements (Chakra v3 uses class containing 'skeleton')
      const skeletons = document.querySelectorAll('[class*="chakra-skeleton"]');
      expect(skeletons.length).toBeGreaterThan(0);

      // Should NOT show "No output" text
      expect(screen.queryByText("No output")).not.toBeInTheDocument();
    });

    it("shows skeleton when isLoading is true EVEN WITH existing output", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="This is existing output that should be hidden during loading"
          evaluatorResults={{}}
          row={0}
          isLoading={true}
        />,
      );

      // Should show skeleton elements (Chakra v3 uses class containing 'skeleton')
      const skeletons = document.querySelectorAll('[class*="chakra-skeleton"]');
      expect(skeletons.length).toBeGreaterThan(0);

      // Should NOT show the existing output text
      expect(
        screen.queryByText("This is existing output that should be hidden during loading"),
      ).not.toBeInTheDocument();
    });

    it("shows output when isLoading is false", () => {
      const target = createTarget();

      renderWithDesignSystem(
        <TargetCellContent
          target={target}
          output="Completed output"
          evaluatorResults={{}}
          row={0}
          isLoading={false}
        />,
      );

      // Should NOT show skeleton
      const skeletons = document.querySelectorAll('[class*="chakra-skeleton"]');
      expect(skeletons.length).toBe(0);

      // Should show the output
      expect(screen.getByText("Completed output")).toBeInTheDocument();
    });
  });

  // Regression #3441 fix 1: the evaluator chip's edit path must open the
  // drawer with both mappingsConfig AND onMappingChange, or the render gate
  // `mappingsConfig && onMappingChange` silently hides the mappings section.
  describe("when the user clicks an evaluator chip's edit", () => {
    const evaluator: EvaluatorConfig = {
      id: "eval-1",
      evaluatorType: "langevals/exact_match",
      dbEvaluatorId: "db-eval-1",
      mappings: {},
      inputs: [
        { identifier: "output", type: "str" },
        { identifier: "expected_output", type: "str" },
      ],
    };

    const targetWithEvaluator = (): TargetConfig => ({
      id: "target-1",
      type: "prompt",
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "output", type: "str" }],
      mappings: {},
    });

    const seedStoreWithEvaluatorAndDataset = () => {
      storeMockState.evaluators = [evaluator];
      storeMockState.datasets = [
        {
          id: "dataset-1",
          name: "Test Dataset",
          columns: [
            { id: "input", name: "input", type: "string" },
            { id: "expected_output", name: "expected_output", type: "string" },
          ],
        },
      ];
    };

    beforeEach(async () => {
      seedStoreWithEvaluatorAndDataset();
      const user = userEvent.setup();

      renderWithDesignSystem(
        <TargetCellContent
          target={targetWithEvaluator()}
          output="some output"
          evaluatorResults={{}}
          row={0}
        />,
      );

      await user.click(screen.getByTestId("evaluator-chip-stub-eval-1"));
    });

    it("registers onMappingChange on the evaluatorEditor flow callbacks", () => {
      expect(mockSetFlowCallbacks).toHaveBeenCalledWith(
        "evaluatorEditor",
        expect.objectContaining({
          onMappingChange: expect.any(Function),
        }),
      );
    });

    it("opens the evaluatorEditor drawer with a mappingsConfig containing availableSources and initialMappings", async () => {
      await waitFor(() => {
        expect(mockOpenDrawer).toHaveBeenCalledWith(
          "evaluatorEditor",
          expect.objectContaining({
            evaluatorType: "langevals/exact_match",
            mappingsConfig: expect.objectContaining({
              availableSources: expect.any(Array),
              initialMappings: expect.any(Object),
            }),
          }),
        );
      });
    });

    it("keeps onMappingChange OUT of mappingsConfig (serializable complexProps constraint, see #3087)", () => {
      expect(mockOpenDrawer).toHaveBeenCalledWith(
        "evaluatorEditor",
        expect.objectContaining({
          mappingsConfig: expect.not.objectContaining({
            onMappingChange: expect.any(Function),
          }),
        }),
      );
    });
  });
});

/** jsdom has no IntersectionObserver, which the popover's positioning asks for. */
const stubIntersectionObserver = () =>
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );

describe("TargetCellContent feedback", () => {
  const own: FeedbackEntry = {
    id: "fb-1",
    rowIndex: 0,
    targetId: "target-1",
    traceId: "trace-1",
    runId: "run-1",
    verdict: "up",
    comment: null,
    category: null,
    author: { id: "user-me", name: "Me" },
    createdAt: 1,
    updatedAt: 1,
    isStoredInRun: true,
    isOwn: true,
  };
  const feedbackOf = (overrides: Partial<CellFeedback> = {}): CellFeedback => ({
    entries: [],
    categories: [],
    mayRate: true,
    onRate: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetStoreMock();
    stubIntersectionObserver();
  });
  afterEach(cleanup);

  /** @scenario A thumb saves at once and opens the comment box */
  it("rates the output with the thumb in its action bar", async () => {
    const user = userEvent.setup();
    const feedback = feedbackOf();

    renderWithDesignSystem(
      <TargetCellContent
        target={createTarget()}
        output="Test output"
        evaluatorResults={{}}
        row={0}
        feedback={feedback}
      />,
    );
    await user.click(screen.getByTestId("feedback-up-target-1"));

    expect(feedback.onRate).toHaveBeenCalledWith({ verdict: "up", comment: undefined });
  });

  /** @scenario A cell with no output, an error or a run in progress offers no thumbs */
  it.each([
    ["no output", { output: "" }],
    ["an error", { error: "boom" }],
    ["a run in progress", { isLoading: true }],
  ])("offers no thumbs on a cell with %s", (_name, props) => {
    renderWithDesignSystem(
      <TargetCellContent
        target={createTarget()}
        output="Test output"
        evaluatorResults={{}}
        row={0}
        feedback={feedbackOf()}
        {...props}
      />,
    );

    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
  });

  /** @scenario A reader without the annotation permission reads the verdicts but cannot rate */
  it("shows the marker but no thumbs to a reader who may not rate", () => {
    renderWithDesignSystem(
      <TargetCellContent
        target={createTarget()}
        output="Test output"
        evaluatorResults={{}}
        row={0}
        feedback={feedbackOf({ mayRate: false, entries: [{ ...own, isOwn: false }] })}
      />,
    );

    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("feedback-marker-target-1")).toBeInTheDocument();
  });

  /** @scenario Escape closes the comment box and leaves the expanded cell open */
  it("closes the comment box on the first Escape and the expanded cell on the second", async () => {
    Element.prototype.getBoundingClientRect = vi.fn(() => ({
      top: 100,
      left: 200,
      width: 300,
      height: 150,
      bottom: 250,
      right: 500,
      x: 200,
      y: 100,
      toJSON: () => {},
    }));
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 200,
    });
    const user = userEvent.setup();
    renderWithDesignSystem(
      <TargetCellContent
        target={createTarget()}
        output="This is some content that would overflow"
        evaluatorResults={{}}
        row={0}
        feedback={feedbackOf({ entries: [own] })}
      />,
    );
    await user.click(screen.getByText(/This is some content/));
    await waitFor(() => expect(screen.getByTestId("expanded-cell-backdrop")).toBeInTheDocument());
    const thumbs = screen.getAllByTestId("feedback-up-target-1");
    await user.click(thumbs[thumbs.length - 1]!);
    await screen.findByRole("textbox", { name: /comment/i });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(screen.getByTestId("expanded-cell-backdrop")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByTestId("expanded-cell-backdrop")).toBeNull());
  });

  /** @scenario A control that goes away with its box open frees the cell's Escape */
  it("closes the expanded cell on the first Escape when the thumbs left with their box open", async () => {
    Element.prototype.getBoundingClientRect = vi.fn(() => ({
      top: 100,
      left: 200,
      width: 300,
      height: 150,
      bottom: 250,
      right: 500,
      x: 200,
      y: 100,
      toJSON: () => {},
    }));
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 200,
    });
    const user = userEvent.setup();
    const cell = (mayRate: boolean) => (
      <TargetCellContent
        target={createTarget()}
        output="This is some content that would overflow"
        evaluatorResults={{}}
        row={0}
        feedback={feedbackOf({ mayRate, entries: [own] })}
      />
    );
    const { rerender } = renderWithDesignSystem(cell(true));
    await user.click(screen.getByText(/This is some content/));
    await waitFor(() => expect(screen.getByTestId("expanded-cell-backdrop")).toBeInTheDocument());
    const thumbs = screen.getAllByTestId("feedback-up-target-1");
    await user.click(thumbs[thumbs.length - 1]!);
    await screen.findByRole("textbox", { name: /comment/i });

    rerender(cell(false));
    await waitFor(() => expect(screen.queryByTestId("feedback-up-target-1")).toBeNull());
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByTestId("expanded-cell-backdrop")).toBeNull());
  });

  /** @scenario A comment typed on one output is never saved on the output that replaces it */
  it("never saves a typed comment on the output that replaced the one it was typed for", async () => {
    const user = userEvent.setup();
    const first = feedbackOf();
    const second = feedbackOf();
    const cell = (feedback: CellFeedback, traceId: string) => (
      <TargetCellContent
        target={createTarget()}
        output="Test output"
        evaluatorResults={{}}
        row={0}
        traceId={traceId}
        feedback={feedback}
      />
    );
    const { rerender } = renderWithDesignSystem(cell(first, "trace-a"));
    await user.click(screen.getByTestId("feedback-up-target-1"));
    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "About A");

    rerender(cell(second, "trace-b"));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());

    expect(second.onRate).not.toHaveBeenCalled();
    expect(first.onRate).toHaveBeenLastCalledWith({ verdict: "up", comment: "About A" });
  });
});
