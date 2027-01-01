/**
 * The reviewer's corrections are opt-in per read, and only the dataset path opts in.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { Trace } from "@langwatch/trace-contract";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  threadQuery: vi.fn((_input: { withEditOverlay?: boolean }) => ({
    data: undefined,
  })),
  digestQuery: vi.fn((_input: { withEditOverlay?: boolean }) => ({
    data: undefined,
  })),
  sampleTraces: [] as unknown[],
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project-1", slug: "acme" },
  }),
}));

vi.mock("../../use-project-span-names.ts", () => ({
  useProjectSpanNames: () => ({
    spanNames: [],
    metadataKeys: [],
    isLoading: false,
    error: null,
  }),
}));

vi.mock("../../use-project-event-types.ts", () => ({
  useProjectEventTypes: () => ({ eventTypes: [], isLoading: false }),
}));

vi.mock("../../../../behavior/use-annotations-by-trace-ids.ts", () => ({
  useAnnotationsByTraceIds: () => ({ data: [] }),
}));

vi.mock("../../../../behavior/trace-api.ts", () => ({
  api: {
    annotationScore: { getAllActive: { useQuery: () => ({ data: [] }) } },
    traces: {
      getTracesWithSpansByThreadIds: { useQuery: mocks.threadQuery },
      getFormattedSpansDigest: { useQuery: mocks.digestQuery },
      getSampleTracesDataset: {
        useQuery: () => ({ data: mocks.sampleTraces }),
      },
    },
  },
}));

const { TracesMapping } = await import("../traces-mapping.tsx");
const { EvaluatorTracesMapping } = await import("../../evaluations/evaluator-traces-mapping.tsx");

const TRACE_IN_A_THREAD: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: { thread_id: "thread-1" },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [],
};

/** What the thread read asked for on its first call. */
function threadReadInput(): { withEditOverlay?: boolean } {
  return mocks.threadQuery.mock.calls[0]?.[0] ?? {};
}

/** What the AI-readable column's own read asked for on its first call. */
function digestReadInput(): { withEditOverlay?: boolean } {
  return mocks.digestQuery.mock.calls[0]?.[0] ?? {};
}

/** A mapping that fills its one column from the AI-readable text. */
const AI_READABLE_MAPPING = {
  mapping: { input: { source: "formatted_trace" as const } },
  expansions: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sampleTraces = [TRACE_IN_A_THREAD];
});

afterEach(cleanup);

describe("given a mapping filled from traces that carry corrections", () => {
  describe("when it reads the conversation behind them", () => {
    /** @scenario "A field mapping reads the conversation the way it reads the traces" */
    it("reads the thread with corrections too", () => {
      renderWithDesignSystem(
        <TracesMapping
          traces={[TRACE_IN_A_THREAD]}
          traceMapping={{ mapping: {}, expansions: [] }}
          targetFields={["input"]}
          shouldApplyCorrections
        />,
      );

      expect(threadReadInput().withEditOverlay).toBe(true);
    });
  });
});

describe("given a mapping filled from the traces as they were captured", () => {
  describe("when it reads the conversation behind them", () => {
    /** @scenario "A field mapping reads the conversation the way it reads the traces" */
    it("reads the thread as captured", () => {
      renderWithDesignSystem(
        <TracesMapping
          traces={[TRACE_IN_A_THREAD]}
          traceMapping={{ mapping: {}, expansions: [] }}
          targetFields={["input"]}
        />,
      );

      expect(threadReadInput().withEditOverlay).toBe(false);
    });
  });
});

describe("given a mapping whose column is the AI-readable trace", () => {
  describe("when the traces it maps carry corrections", () => {
    /** @scenario "The AI-readable column is read the way the rest of the mapping is" */
    it("reads the trace behind that column with corrections", () => {
      renderWithDesignSystem(
        <TracesMapping
          traces={[TRACE_IN_A_THREAD]}
          traceMapping={AI_READABLE_MAPPING}
          targetFields={["input"]}
          shouldApplyCorrections
        />,
      );

      expect(digestReadInput().withEditOverlay).toBe(true);
    });
  });

  describe("when the traces it maps are the captured ones", () => {
    /** @scenario "The AI-readable column is read the way the rest of the mapping is" */
    it("reads the trace behind that column as captured", () => {
      renderWithDesignSystem(
        <TracesMapping
          traces={[TRACE_IN_A_THREAD]}
          traceMapping={AI_READABLE_MAPPING}
          targetFields={["input"]}
        />,
      );

      expect(digestReadInput().withEditOverlay).toBe(false);
    });
  });
});

describe("given an evaluator being set up against sample traces", () => {
  describe("when its mapping reads the conversation behind them", () => {
    /** @scenario "A field mapping reads the conversation the way it reads the traces" */
    it("reads the thread as captured", () => {
      renderWithDesignSystem(
        <EvaluatorTracesMapping
          traceMapping={{ mapping: {}, expansions: [] }}
          targetFields={["input"]}
        />,
      );

      expect(threadReadInput().withEditOverlay).toBe(false);
    });
  });
});

describe("given a follow-up of an online evaluation", () => {
  const FIELDS = [
    { key: "Reason", label: "Reason" },
    { key: "input", label: "input" },
  ];

  /** @scenario "A column takes another value of the evaluation or a field of the trace" */
  it("offers the evaluation's values above the trace's and maps the one picked", () => {
    const setTraceMapping = vi.fn();
    renderWithDesignSystem(
      <EvaluatorTracesMapping
        traceMapping={{ mapping: { notes: { source: "input" } }, expansions: [] }}
        targetFields={["notes"]}
        setTraceMapping={setTraceMapping}
        matchedResultFields={FIELDS}
      />,
    );
    const picker = screen.getByRole("combobox", { name: "Value for notes" });
    expect(
      within(picker)
        .getAllByRole("group")
        .map((group) => group.getAttribute("label")),
    ).toEqual(["This Evaluation", "Current Trace", "Current Thread"]);

    fireEvent.change(picker, { target: { value: "matched_result:Reason" } });

    expect(picker).toHaveValue("matched_result:Reason");
    expect(setTraceMapping).toHaveBeenLastCalledWith({
      mapping: { notes: expect.objectContaining({ source: "matched_result", key: "Reason" }) },
      expansions: [],
    });
  });

  /** @scenario "A column takes another value of the evaluation or a field of the trace" */
  it("keeps showing a mapped variable the evaluation no longer has", () => {
    renderWithDesignSystem(
      <EvaluatorTracesMapping
        traceMapping={{
          mapping: { notes: { source: "matched_result", key: "gone" } },
          expansions: [],
        }}
        targetFields={["notes"]}
        matchedResultFields={FIELDS}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Value for notes" })).toHaveDisplayValue("gone");
  });
});
