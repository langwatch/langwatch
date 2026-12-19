/** @vitest-environment jsdom */

import type * as annotationContractModule from "@langwatch/annotation-contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AnnotationTestHarness,
  StubAnnotationHost,
  type StubAnnotationHostOptions,
} from "../../../testing.tsx";

/**
 * Every spy is created once, at hoist time, never inside a mock factory's
 * return value — a hook called every render would build a fresh `vi.fn()`,
 * leaving nothing for the test to assert against the one the component held.
 */
const mocks = vi.hoisted(() => ({
  items: [] as unknown[],
  scoreTypes: [] as { id: string; name: string; active: boolean }[],
  redaction: {
    isRedacted: { input: false, output: false },
    visibleTo: { input: null as string | null, output: null as string | null },
  },
  deleteMutate: vi.fn(),
  downloadCsv: vi.fn(),
  noop: vi.fn(),
  utils: {
    annotation: {
      getOptimizedAnnotationQueues: { invalidate: vi.fn() },
      getPendingItemsCount: { invalidate: vi.fn() },
      getAssignedItemsCount: { invalidate: vi.fn() },
      getQueueItemsCounts: { invalidate: vi.fn() },
    },
    personalWorkspaceFeatures: { get: { invalidate: vi.fn() } },
  },
  queueReadArgs: null as Record<string, unknown> | null,
  langy: { canAsk: false, ask: vi.fn() },
  gateAllows: true,
}));

vi.mock("@langwatch/langy-client", () => ({
  useAskLangy: () => ({ canAsk: mocks.langy.canAsk, ask: mocks.langy.ask }),
}));

vi.mock("../../../behavior/use-annotation-queues.ts", () => ({
  useAnnotationQueues: (args: Record<string, unknown>) => {
    mocks.queueReadArgs = args;

    return {
      assignedQueueItems: mocks.items,
      totalCount: mocks.items.length,
      queuesLoading: false,
    };
  },
}));

vi.mock("@langwatch/csv/download", () => ({ downloadCsv: mocks.downloadCsv }));

vi.mock("../../../behavior/annotation-api.ts", () => ({
  annotationApi: {
    useUtils: () => mocks.utils,
    annotationScore: { getAll: { useQuery: () => ({ data: mocks.scoreTypes }) } },
    traces: {
      getFieldRedactionStatus: {
        useQuery: () => ({ data: mocks.redaction, isLoading: false }),
      },
    },
    personalWorkspaceFeatures: {
      get: { useQuery: () => ({ data: { datasets: true } }) },
      enableAll: { useMutation: () => ({ mutateAsync: mocks.noop, isPending: false }) },
    },
    organization: {
      getOrganizationWithMembersAndTheirTeams: {
        useQuery: () => ({ data: { members: [] } }),
      },
    },
    annotation: {
      deleteQueueItems: {
        useMutation: () => ({ mutate: mocks.deleteMutate, isPending: false }),
      },
      getQueues: { useQuery: () => ({ data: [] }) },
      createQueueItem: {
        useMutation: () => ({ mutate: mocks.noop, isPending: false }),
      },
    },
  },
}));

// The dataset gate and its dialog have their own suite; here the gate only has
// to answer so a row action can proceed.
vi.mock("../../../behavior/use-personal-feature-gate.ts", () => ({
  usePersonalDatasetGate: () => ({
    isGated: false,
    requestEnable: () => Promise.resolve(mocks.gateAllows),
    dialogState: {
      open: false,
      onConfirm: mocks.noop,
      onCancel: mocks.noop,
      isEnabling: false,
    },
  }),
}));
vi.mock("../../blocks/personal-feature-gate-dialog.tsx", () => ({
  PersonalFeatureGateDialog: () => null,
}));

// The range popover has its own module and its own unit tests; here it only
// has to say which window the list is applying and offer the way back.
vi.mock("../../elements/period-picker.tsx", () => ({
  PeriodPicker: ({
    label,
    isAllTime,
    clearPeriod,
  }: {
    label?: string;
    isAllTime?: boolean;
    clearPeriod?: () => void;
  }) => (
    <div data-testid="period-picker">
      {label ?? (isAllTime ? "All time" : "Last 30 days")}
      {clearPeriod && (
        <button type="button" onClick={clearPeriod}>
          All time
        </button>
      )}
    </div>
  ),
}));

const { AnnotationList } = await import("../annotation-list.tsx");
const { groupedAnnotationsToRows } = await import("../../../model/annotation-row.ts");
const { csvFileName } = await import("../../../model/annotation-export.ts");
type AnnotationWithUser = annotationContractModule.AnnotationWithUser;

const annotation = (overrides: Partial<AnnotationWithUser> = {}): AnnotationWithUser => ({
  id: "annotation-1",
  comment: null,
  expectedOutput: null,
  scoreOptions: null,
  isThumbsUp: null,
  traceId: "trace-1",
  projectId: "proj-1",
  userId: "user-1",
  email: null,
  anchorKind: null,
  anchorId: null,
  anchorPath: null,
  createdAt: new Date("2026-08-02T10:00:00Z"),
  updatedAt: new Date("2026-08-02T10:00:00Z"),
  user: { id: "user-1", name: "Ana", image: null },
  ...overrides,
});

const setItems = (
  items: {
    id: string;
    traceId: string;
    doneAt?: Date | null;
    annotations?: unknown[];
    input?: string;
    output?: string;
    startedAt?: number;
  }[],
) => {
  mocks.items = items.map((item) => ({
    id: item.id,
    traceId: item.traceId,
    doneAt: item.doneAt ?? null,
    createdAt: new Date("2026-08-01T10:00:00Z"),
    createdByUser: { id: "queuer", name: "Bo", image: null },
    annotations: item.annotations ?? [],
    trace: {
      trace_id: item.traceId,
      input: { value: item.input ?? "the question" },
      output: { value: item.output ?? "the answer" },
      timestamps: { started_at: item.startedAt ?? 1754049600000 },
    },
  }));
};

type ListProps = Omit<Parameters<typeof AnnotationList>[0], "host">;

function renderList(props: ListProps, options: StubAnnotationHostOptions = {}) {
  const host = new StubAnnotationHost(options);

  const view = render(
    <AnnotationTestHarness host={host}>
      <AnnotationList {...props} host={host} />
    </AnnotationTestHarness>,
  );

  return {
    ...view,
    host,
    onAddress: (next: StubAnnotationHostOptions) => {
      const moved = new StubAnnotationHost(next);

      view.rerender(
        <AnnotationTestHarness host={moved}>
          <AnnotationList {...props} host={moved} />
        </AnnotationTestHarness>,
      );

      return moved;
    },
  };
}

const renderQueuePage = (props: Partial<ListProps> = {}, options: StubAnnotationHostOptions = {}) =>
  renderList({ view: "inbox", ...props }, options);

const renderAllPage = (
  groups: Parameters<typeof groupedAnnotationsToRows>[0],
  options: StubAnnotationHostOptions = {},
) => renderList({ view: "all", rows: groupedAnnotationsToRows(groups) }, options);

const columnHeaders = () =>
  screen.getAllByRole("columnheader").map((header) => header.textContent ?? "");

/**
 * One user-event instance for the whole file. `setup()` installs document-level
 * pointer, keyboard and clipboard state and hands back no way to take it off
 * again, so calling it per test stacks one set of that state per test.
 */
const user = userEvent.setup({ pointerEventsCheck: 0 });

const openRowMenu = async (traceId: string) => {
  await user.click(screen.getByRole("button", { name: `Actions for trace ${traceId}` }));

  return user;
};

/** A range the reviewer actually picked, as the address states it. */
const PICKED_RANGE: StubAnnotationHostOptions = {
  route: { params: {}, query: { period: "30d" } },
};

beforeEach(() => {
  window.localStorage.clear();
  mocks.deleteMutate.mockReset();
  mocks.downloadCsv.mockReset();
  mocks.langy = { canAsk: false, ask: vi.fn() };
  mocks.gateAllows = true;
  mocks.utils.annotation.getOptimizedAnnotationQueues.invalidate.mockClear();
  mocks.scoreTypes = [];

  mocks.redaction = {
    isRedacted: { input: false, output: false },
    visibleTo: { input: null, output: null },
  };

  mocks.queueReadArgs = null;
  setItems([{ id: "item-1", traceId: "trace-1" }]);
});
afterEach(cleanup);

describe("given the annotations list shows rows", () => {
  /** @scenario "Row actions use an overflow menu" */
  it("ends every row with an actions menu that does not open the row", async () => {
    const { host } = renderQueuePage();

    await openRowMenu("trace-1");

    expect(await screen.findByText("View trace")).toBeInTheDocument();
    expect(host.navigations).toEqual([]);
    expect(host.queries).toEqual([]);
  });

  /** @scenario "Row actions use an overflow menu" */
  it("writes the trace drawer address with the partition hint", async () => {
    const { host } = renderQueuePage();

    const user = await openRowMenu("trace-1");
    await user.click(await screen.findByText("View trace"));

    expect(host.lastQuery).toMatchObject({
      "drawer.open": "traceV2Details",
      "drawer.traceId": "trace-1",
      "drawer.t": "1754049600000",
    });
  });

  /** @scenario "Row actions use an overflow menu" */
  it("adds only that row's trace to a dataset", async () => {
    setItems([
      { id: "item-1", traceId: "trace-1" },
      { id: "item-2", traceId: "trace-2" },
    ]);

    const { host } = renderQueuePage();

    const user = await openRowMenu("trace-2");
    await user.click(await screen.findByText("Add to dataset"));

    await vi.waitFor(() =>
      expect(host.lastQuery).toMatchObject({
        "drawer.open": "addDatasetRecord",
        "drawer.selectedTraceIds": "trace-2",
      }),
    );
  });

  /** @scenario "Row actions use an overflow menu" */
  it("removes only that queue item", async () => {
    setItems([
      { id: "item-1", traceId: "trace-1" },
      { id: "item-2", traceId: "trace-2" },
    ]);

    renderQueuePage();

    const user = await openRowMenu("trace-2");
    await user.click(await screen.findByText("Remove from queue"));

    expect(mocks.deleteMutate).toHaveBeenCalledWith({
      projectId: "proj-1",
      queueItemIds: ["item-2"],
    });
  });

  /** @scenario "Row navigation follows review state" */
  it("takes a waiting row to the annotation flow", () => {
    const { host } = renderQueuePage();

    fireEvent.click(screen.getByText("the question"));

    expect(host.navigations).toEqual(["/test-project/annotations/my-queue?queue-item=item-1"]);
  });

  /** @scenario "Row navigation follows review state" */
  it("takes a finished row to the trace drawer", () => {
    setItems([{ id: "item-1", traceId: "trace-1", doneAt: new Date("2026-08-03") }]);
    const { host } = renderQueuePage();

    fireEvent.click(screen.getByText("the question"));

    expect(host.navigations).toEqual([]);

    expect(host.lastQuery).toMatchObject({
      "drawer.open": "traceV2Details",
      "drawer.traceId": "trace-1",
      "drawer.t": "1754049600000",
    });
  });

  /** @scenario "Score and content columns follow project and privacy state" */
  it("shows the content when a privacy rule lets the reader read it", () => {
    renderQueuePage();

    expect(screen.getByText("the question")).toBeInTheDocument();
    expect(screen.getByText("the answer")).toBeInTheDocument();
    expect(screen.queryByText("Redacted")).not.toBeInTheDocument();
  });

  /** @scenario "Score and content columns follow project and privacy state" */
  it("hides the content behind the marker when a privacy rule does not", () => {
    mocks.redaction = {
      isRedacted: { input: true, output: true },
      visibleTo: { input: "Admins", output: "no one" },
    };

    renderQueuePage();

    expect(screen.queryByText("the question")).not.toBeInTheDocument();
    expect(screen.queryByText("the answer")).not.toBeInTheDocument();
    expect(screen.getAllByText("Redacted")).toHaveLength(2);
    expect(screen.getByText("(visible to Admins)")).toBeInTheDocument();
    expect(screen.getByText("(hidden by privacy settings)")).toBeInTheDocument();
  });

  /** @scenario "Dates and compact annotation summaries match the page" */
  it("titles the date column by when the row was queued", () => {
    renderQueuePage();

    expect(columnHeaders()).toContain("Date queued");
    expect(columnHeaders()).not.toContain("Date annotated");
  });

  /** @scenario "Queue pages filter and date their queue items" */
  it("offers pending, completed and all", async () => {
    renderQueuePage();

    fireEvent.click(screen.getByRole("button", { name: /Status/ }));

    expect(await screen.findByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("All")).toBeInTheDocument();
  });

  it("names the chosen status on the filter", () => {
    renderQueuePage();

    expect(screen.getByRole("button", { name: /Status: Pending/ })).toBeInTheDocument();
  });

  /** @scenario "Queue edits begin at the queue entry" */
  it("leaves editing the queue to the sidebar", () => {
    renderQueuePage({ view: "queue", queueId: "queue-1" });

    expect(screen.queryByRole("button", { name: "Queue actions" })).not.toBeInTheDocument();
    expect(screen.queryByText("Edit queue")).not.toBeInTheDocument();
  });

  /** @scenario "The header controls sit outside the sideways-scrolling region" */
  it("scrolls only the table sideways", () => {
    renderQueuePage();

    const scrollers = screen.getAllByTestId("annotations-table-scroll");
    expect(scrollers).toHaveLength(1);
    const scroller = scrollers[0]!;
    expect(scroller.contains(screen.getByRole("button", { name: /Status/ }))).toBe(false);
    expect(scroller.contains(screen.getByRole("button", { name: /Export/ }))).toBe(false);
    expect(scroller.contains(screen.getByTestId("period-picker"))).toBe(false);
  });

  /** @scenario "Queue pages filter and date their queue items" */
  it("asks for no date range and lists work queued long ago", () => {
    renderQueuePage();

    expect(mocks.queueReadArgs?.startDate).toBeUndefined();
    expect(mocks.queueReadArgs?.endDate).toBeUndefined();
    expect(screen.getByText("the question")).toBeInTheDocument();
    expect(screen.getByTestId("period-picker")).toHaveTextContent("All time");
  });

  describe("when the reviewer picks a date range", () => {
    it("narrows the read to that range and names it", () => {
      renderQueuePage({}, PICKED_RANGE);

      expect(mocks.queueReadArgs?.startDate).toBeInstanceOf(Date);
      expect(mocks.queueReadArgs?.endDate).toBeInstanceOf(Date);
      expect(screen.getByTestId("period-picker")).toHaveTextContent("Last 30 days");
    });

    /** @scenario "Queue pages filter and date their queue items" */
    it("takes the range back off when All time is picked", () => {
      const { host } = renderQueuePage(
        {},
        { route: { params: {}, query: { period: "30d", pageOffset: "25" } } },
      );

      fireEvent.click(screen.getByRole("button", { name: "All time" }));

      expect(host.lastQuery).toEqual({
        period: undefined,
        startDate: undefined,
        endDate: undefined,
        pageOffset: "25",
      });
    });
  });

  /** @scenario "Export describes the visible list" */
  it("exports the rows on screen with the table's own columns", async () => {
    mocks.scoreTypes = [{ id: "score-1", name: "Helpfulness", active: true }];

    setItems([
      {
        id: "item-1",
        traceId: "trace-1",
        annotations: [
          annotation({
            comment: "clear enough",
            scoreOptions: { "score-1": { value: "good", reason: "on point" } },
          }),
        ],
      },
      { id: "item-2", traceId: "trace-2" },
    ]);

    renderQueuePage();

    await user.click(screen.getByRole("button", { name: /Export/ }));
    await user.click(await screen.findByText("Download CSV"));

    const call = mocks.downloadCsv.mock.calls[0]?.[0];

    expect(call.fields).toEqual([
      "Date queued",
      "Status",
      "Queued by",
      "Trace ID",
      "Input",
      "Output",
      "Comments",
      "Suggestions",
      "Helpfulness",
      "Annotators",
    ]);

    expect(call.rows).toHaveLength(2);
    expect(call.rows[0]).toContain("trace-1");
    expect(call.rows[0]).toContain("Pending");
    expect(call.rows[0]).toContain("good (on point)");
    expect(call.fileName).toBe(csvFileName("Annotations"));
  });
});

describe("given a row carries comments", () => {
  /** @scenario "Dates and compact annotation summaries match the page" */
  it("counts the comments and lists them on hover", async () => {
    setItems([
      {
        id: "item-1",
        traceId: "trace-1",
        annotations: [
          annotation({ id: "a1", comment: "reads well" }),
          annotation({
            id: "a2",
            comment: "missing the caveat",
            user: { id: "user-2", name: "Bo", image: null },
          }),
        ],
      },
    ]);

    renderQueuePage();

    const chip = screen.getByTestId("annotation-comments-chip");
    expect(chip).toHaveTextContent("2");

    await user.hover(chip);

    expect(await screen.findByText("reads well")).toBeInTheDocument();
    expect(screen.getByText("missing the caveat")).toBeInTheDocument();
    expect(screen.getByText("Bo")).toBeInTheDocument();
  });

  /** @scenario "Dates and compact annotation summaries match the page" */
  it("names the part of the trace each comment was left on", async () => {
    setItems([
      {
        id: "item-1",
        traceId: "trace-1",
        annotations: [
          annotation({ id: "a1", comment: "the whole answer misses the point" }),
          annotation({
            id: "a2",
            comment: "this field is wrong",
            anchorKind: "field",
            anchorId: "trace-1",
            anchorPath: "output",
          }),
          annotation({
            id: "a3",
            comment: "the retriever got the wrong question",
            anchorKind: "field",
            anchorId: "span-abc123",
            anchorPath: "input",
          }),
        ],
      },
    ]);

    renderQueuePage();

    await user.hover(screen.getByTestId("annotation-comments-chip"));

    expect(await screen.findByText("Trace · Output")).toBeInTheDocument();
    expect(screen.getByText("Span span-abc123 · Input")).toBeInTheDocument();
    // The comment about the trace as a whole is named by nothing, so a reader
    // never has to work out which of the three is the plain one.
    expect(screen.queryByText("Trace")).not.toBeInTheDocument();
  });

  /** @scenario "Dates and compact annotation summaries match the page" */
  it("shows no chip when nothing was said", () => {
    setItems([{ id: "item-1", traceId: "trace-1", annotations: [annotation()] }]);
    renderQueuePage();

    expect(screen.queryByTestId("annotation-comments-chip")).not.toBeInTheDocument();
  });
});

describe("given the project collects scores", () => {
  /** @scenario "Score and content columns follow project and privacy state" */
  it("folds the scores into one column and keeps each type's own column off until picked", async () => {
    mocks.scoreTypes = [
      { id: "score-1", name: "Helpfulness", active: true },
      { id: "score-2", name: "Tone", active: true },
      { id: "score-3", name: "Retired", active: false },
    ];

    renderQueuePage();

    expect(columnHeaders()).toContain("Scores");
    expect(columnHeaders()).not.toContain("Helpfulness");

    await user.click(screen.getByRole("button", { name: "Show or hide columns in the table" }));
    await user.click(await screen.findByRole("checkbox", { name: "Helpfulness" }));

    const headers = columnHeaders();
    expect(headers).toContain("Helpfulness");
    expect(headers).not.toContain("Tone");
    expect(headers).not.toContain("Retired");
    expect(screen.getAllByRole("row")[1]!.children).toHaveLength(headers.length);
  });

  it("hides a standard column the reviewer unticks", async () => {
    renderQueuePage();

    await user.click(screen.getByRole("button", { name: "Show or hide columns in the table" }));
    await user.click(await screen.findByRole("checkbox", { name: "Comments" }));

    expect(columnHeaders()).not.toContain("Comments");
  });

  /** @scenario "Score and content columns follow project and privacy state" */
  it("adds no score column when none is active", () => {
    mocks.scoreTypes = [
      { id: "score-1", name: "Retired", active: false },
      { id: "score-2", name: "Also retired", active: false },
    ];

    renderQueuePage();

    const headers = columnHeaders();
    expect(headers).not.toContain("Retired");
    expect(screen.getAllByRole("row")[1]!.children).toHaveLength(headers.length);
  });
});

describe("given a row carries suggestions", () => {
  /** @scenario "Dates and compact annotation summaries match the page" */
  it("counts the suggestions and lists them with their authors on hover", async () => {
    setItems([
      {
        id: "item-1",
        traceId: "trace-1",
        annotations: [
          annotation({ id: "a1", expectedOutput: "a better answer" }),
          annotation({
            id: "a2",
            expectedOutput: "thirty days, not thirty weeks",
            anchorKind: "field",
            anchorId: "span-abc123",
            anchorPath: "output",
            user: { id: "user-2", name: "Bo", image: null },
          }),
        ],
      },
    ]);

    renderQueuePage();

    // The wall of text lives behind the count, so the table stays scannable.
    expect(columnHeaders()).toContain("Suggestions");
    expect(columnHeaders()).not.toContain("Expected output");
    const chip = screen.getByTestId("annotation-suggestions-chip");
    expect(chip).toHaveTextContent("2");
    expect(chip).not.toHaveTextContent("a better answer");

    await user.hover(chip);

    expect(await screen.findByText("a better answer")).toBeInTheDocument();
    expect(screen.getByText("thirty days, not thirty weeks")).toBeInTheDocument();
    expect(screen.getByText("Bo")).toBeInTheDocument();
    expect(screen.getByText("Span span-abc123 · Output")).toBeInTheDocument();
  });

  /** @scenario "Dates and compact annotation summaries match the page" */
  it("shows no chip when nothing was suggested", () => {
    setItems([
      {
        id: "item-1",
        traceId: "trace-1",
        annotations: [annotation({ comment: "reads well" })],
      },
    ]);

    renderQueuePage();

    expect(screen.queryByTestId("annotation-suggestions-chip")).not.toBeInTheDocument();
    expect(screen.getByTestId("annotation-comments-chip")).toBeInTheDocument();
  });
});

describe("given the all annotations page", () => {
  /** @scenario "Dates and compact annotation summaries match the page" */
  it("dates a row by its newest annotation", () => {
    renderAllPage([
      {
        traceId: "trace-1",
        annotations: [
          annotation({ id: "a1", createdAt: new Date("2026-07-01T10:00:00Z") }),
          annotation({ id: "a2", createdAt: new Date("2026-07-20T10:00:00Z") }),
        ],
      },
    ]);

    expect(columnHeaders()).toContain("Date annotated");

    expect(
      screen.getByText(new Date("2026-07-20T10:00:00Z").toLocaleDateString()),
    ).toBeInTheDocument();
  });

  /** @scenario "All annotations keeps its independent date range and pages grouped rows" */
  it("names its own window and offers no All time choice", () => {
    renderAllPage([{ traceId: "trace-1", annotations: [] }]);

    expect(screen.getByTestId("period-picker")).toHaveTextContent("Last 30 days");
    expect(screen.queryByRole("button", { name: "All time" })).not.toBeInTheDocument();
  });

  /** @scenario "All annotations keeps its independent date range and pages grouped rows" */
  it("offers no status filter", () => {
    renderAllPage([{ traceId: "trace-1", annotations: [] }]);

    expect(screen.queryByRole("button", { name: /Status/ })).not.toBeInTheDocument();
  });

  /** @scenario "Row navigation follows review state" */
  it("opens the trace drawer on a row click", () => {
    const { host } = renderAllPage([{ traceId: "trace-1", annotations: [] }]);

    fireEvent.click(screen.getAllByText("<empty>")[0]!);

    expect(host.navigations).toEqual([]);

    expect(host.lastQuery).toEqual({
      "drawer.open": "traceV2Details",
      "drawer.traceId": "trace-1",
    });
  });

  /** @scenario "Row actions use an overflow menu" */
  it("offers no remove-from-queue in the row menu", async () => {
    renderAllPage([{ traceId: "trace-1", annotations: [] }]);

    await openRowMenu("trace-1");

    expect(await screen.findByText("View trace")).toBeInTheDocument();
    expect(screen.queryByText("Remove from queue")).not.toBeInTheDocument();
  });

  /** @scenario "All annotations keeps its independent date range and pages grouped rows" */
  it("shows one page of grouped annotations at a time", () => {
    const groups = Array.from({ length: 30 }, (_, index) => ({
      traceId: `trace-${index}`,
      annotations: [],
    }));

    const view = renderAllPage(groups);

    // 25 rows plus the header row.
    expect(screen.getAllByRole("row")).toHaveLength(26);

    expect(screen.getByTestId("pagination-indicator")).toHaveTextContent(
      "30 rows · showing 1–25 · per page",
    );

    view.onAddress({ route: { params: {}, query: { pageOffset: "25" } } });

    expect(screen.getAllByRole("row")).toHaveLength(6);
  });
});

describe("given an all-items row whose note sits on a span", () => {
  /** @scenario Opening an all-items row writes the focused drawer address */
  it("opens the trace view on that span", () => {
    const { host } = renderAllPage([
      {
        traceId: "trace-1",
        annotations: [
          annotation({ comment: "wrong tool", anchorKind: "span", anchorId: "span-7" }),
        ],
      },
    ]);

    fireEvent.click(screen.getAllByText("<empty>")[0]!);

    expect(host.lastQuery).toEqual({
      "drawer.open": "traceV2Details",
      "drawer.traceId": "trace-1",
      "drawer.mode": "trace",
      "drawer.span": "span-7",
    });
  });
});

describe("given a queue list with nothing pending", () => {
  /** @scenario An empty queue list links to All items */
  it("offers the way to all items", async () => {
    setItems([]);
    const { host } = renderQueuePage();

    expect(screen.getByText("Nothing is waiting for you")).toBeInTheDocument();
    await user.click(screen.getByText("See all items"));

    expect(host.navigations).toEqual(["/test-project/annotations/all"]);
  });
});

describe("given the export menu", () => {
  const openExport = async () => {
    await user.click(screen.getByRole("button", { name: /Export/ }));
  };

  /** @scenario Download CSV keeps the list's own export */
  it("downloads what the screen hands it on all items", async () => {
    const onDownloadCsv = vi.fn();
    renderList({
      view: "all",
      rows: groupedAnnotationsToRows([{ traceId: "trace-1", annotations: [] }]),
      onDownloadCsv,
    });

    await openExport();
    await user.click(await screen.findByText("Download CSV"));

    expect(onDownloadCsv).toHaveBeenCalledTimes(1);
    expect(mocks.downloadCsv).not.toHaveBeenCalled();
  });

  /** @scenario Add to dataset hands every listed trace to the dataset drawer */
  it("hands every listed trace to the dataset drawer once", async () => {
    const groups = Array.from({ length: 30 }, (_, index) => ({
      traceId: `trace-${index}`,
      annotations: [],
    }));
    const { host } = renderAllPage(groups);

    await openExport();
    await user.click(await screen.findByText("Add to dataset"));

    await vi.waitFor(() =>
      expect(host.lastQuery).toMatchObject({
        "drawer.open": "addDatasetRecord",
        "drawer.selectedTraceIds": groups.map((group) => group.traceId).join(","),
      }),
    );
  });

  /** @scenario Create dataset makes a dataset first and then adds the traces to it */
  it("opens the dataset editor, then the hand-off on the dataset it saved", async () => {
    setItems([
      { id: "item-1", traceId: "trace-1" },
      { id: "item-2", traceId: "trace-1" },
      { id: "item-3", traceId: "trace-2" },
    ]);
    const { host } = renderQueuePage();

    await openExport();
    await user.click(await screen.findByText("Create dataset"));

    await vi.waitFor(() => expect(host.drawers.at(-1)?.name).toBe("addOrEditDataset"));
    const params = host.drawers.at(-1)!.params as {
      onSuccess: (saved: { datasetId: string }) => void;
      onClose: () => void;
    };
    params.onSuccess({ datasetId: "dataset-9" });
    params.onClose();

    expect(host.lastQuery).toMatchObject({
      "drawer.open": "addDatasetRecord",
      "drawer.selectedTraceIds": "trace-1,trace-2",
      "drawer.datasetId": "dataset-9",
    });
  });

  /** @scenario Create dataset makes a dataset first and then adds the traces to it */
  it("only closes when the editor closes without saving", async () => {
    const { host } = renderQueuePage({}, { route: { params: {}, query: { period: "30d" } } });

    await openExport();
    await user.click(await screen.findByText("Create dataset"));

    await vi.waitFor(() => expect(host.drawers.at(-1)?.name).toBe("addOrEditDataset"));
    (host.drawers.at(-1)!.params as { onClose: () => void }).onClose();

    expect(host.lastQuery).toEqual({ period: "30d" });
  });

  describe("when the list holds more traces than one hand-off takes", () => {
    const groups = Array.from({ length: 205 }, (_, index) => ({
      traceId: `trace-${index}`,
      annotations: [],
    }));
    const leftOutTitle = "Adding the first 200 of 205 traces";

    /** @scenario A declined dataset gate or a cancelled dataset says nothing was added */
    it("says what it left out only once Add to dataset opens the hand-off", async () => {
      const { host } = renderAllPage(groups);

      await openExport();
      await user.click(await screen.findByText("Add to dataset"));

      await vi.waitFor(() =>
        expect(host.lastQuery).toMatchObject({ "drawer.open": "addDatasetRecord" }),
      );
      expect(host.successes.map((notice) => notice.title)).toEqual([leftOutTitle]);
    });

    /** @scenario A declined dataset gate or a cancelled dataset says nothing was added */
    it("says nothing when the reader declines the dataset gate", async () => {
      mocks.gateAllows = false;
      const { host } = renderAllPage(groups);

      await openExport();
      await user.click(await screen.findByText("Add to dataset"));

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.lastQuery).toBeUndefined();
      expect(host.successes).toEqual([]);
    });

    /** @scenario A declined dataset gate or a cancelled dataset says nothing was added */
    it("says nothing when the new dataset is never saved, and says it once it is", async () => {
      const { host } = renderAllPage(groups);

      await openExport();
      await user.click(await screen.findByText("Create dataset"));
      await vi.waitFor(() => expect(host.drawers.at(-1)?.name).toBe("addOrEditDataset"));
      expect(host.successes).toEqual([]);
      (host.drawers.at(-1)!.params as { onClose: () => void }).onClose();
      expect(host.successes).toEqual([]);

      await openExport();
      await user.click(await screen.findByText("Create dataset"));
      await vi.waitFor(() => expect(host.drawers.length).toBe(2));
      const params = host.drawers.at(-1)!.params as {
        onSuccess: (saved: { datasetId: string }) => void;
        onClose: () => void;
      };
      params.onSuccess({ datasetId: "dataset-9" });
      params.onClose();
      expect(host.successes.map((notice) => notice.title)).toEqual([leftOutTitle]);
    });
  });

  /** @scenario Create scenario asks Langy with the annotated traces attached */
  it("asks Langy about these annotations with each trace attached", async () => {
    mocks.langy.canAsk = true;
    setItems([
      { id: "item-1", traceId: "trace-1" },
      { id: "item-2", traceId: "trace-2" },
    ]);
    renderQueuePage();

    await openExport();
    await user.click(await screen.findByText("Create scenario from these annotations"));

    expect(mocks.langy.ask).toHaveBeenCalledWith({
      question: expect.stringContaining("these annotations"),
      context: [
        { kind: "trace", ref: "trace-1", label: "Trace trace-1" },
        { kind: "trace", ref: "trace-2", label: "Trace trace-2" },
      ],
    });
  });

  /** @scenario Create scenario is not offered where Langy cannot be asked */
  it("does not offer a scenario where Langy cannot be asked", async () => {
    renderQueuePage();

    await openExport();

    expect(await screen.findByText("Create dataset")).toBeInTheDocument();
    expect(screen.queryByText("Create scenario from these annotations")).not.toBeInTheDocument();
  });
});
