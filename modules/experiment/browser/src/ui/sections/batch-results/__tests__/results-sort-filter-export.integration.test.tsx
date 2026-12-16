import "@testing-library/jest-dom/vitest";
/**
 * The results table's column sort and filter controls, and the Export menu that follows them.
 *
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useResultRowView } from "../../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  type DatasetEntry,
  useResultsDatasetExport,
} from "../../../../behavior/batch-evaluation-results/use-results-dataset-export.ts";
import { ResultFeedbackProvider } from "../../../../behavior/result-feedback-context.ts";
import type { ResultFeedbackHandle } from "../../../../behavior/use-result-feedback.ts";
import {
  EMPTY_ROW_VIEW,
  type ResultRowView,
} from "../../../../model/batch-evaluation-results.row-view.ts";
import {
  type FeedbackEntry,
  type FeedbackIndex,
  indexFeedback,
} from "../../../../model/result-feedback.ts";
import type {
  BatchEvaluationData,
  ComparisonRunData,
} from "../../batch-evaluation-results.types.ts";
import { AddResultsToDatasetDialog } from "../add-results-to-dataset-dialog.tsx";
import { BatchEvaluationResultsTable } from "../batch-evaluation-results-table.tsx";
import { ResultsExportMenu } from "../results-export-menu.tsx";

const openDrawer = vi.fn();
type CreateRecordsInput = { datasetId: string; entries: Record<string, unknown>[] };
const writes: string[] = [];
const createRecords = vi.fn(async (_input: CreateRecordsInput) => {
  writes.push("create");
  return {};
});
const deleteRecords = vi.fn(async (_input: { recordIds: string[] }) => {
  writes.push("delete");
  return { count: 0 };
});
const downloadCsv = vi.fn();
/** The ratings the CSV download reads when it starts; undefined is a failed read. */
const exportFeedback: { current: { index: FeedbackIndex; isTruncated: boolean } | undefined } = {
  current: undefined,
};

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer }),
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("@langwatch/dataset-client", () => ({
  AddOrEditDatasetRoutedDrawerToken: "addOrEditDataset",
  SelectDatasetDrawerToken: "selectDataset",
  datasetClient: {
    datasetRecord: {
      create: { useMutation: () => ({ mutateAsync: createRecords }) },
      deleteMany: { useMutation: () => ({ mutateAsync: deleteRecords }) },
    },
    useUtils: () => ({ dataset: { getAll: { invalidate: async () => undefined } } }),
  },
}));

vi.mock("../../../../behavior/batch-evaluation-results/use-feedback-for-export.ts", () => ({
  useFeedbackForExport: () => async () => exportFeedback.current,
}));

vi.mock("../../batch-evaluation-results.csv.ts", () => ({
  downloadCsv: (...args: unknown[]) => downloadCsv(...args),
}));

const target = (passed: boolean, output: string) => ({
  targetId: "t1",
  output: { output },
  cost: 0.001,
  duration: 100,
  error: null,
  traceId: null,
  evaluatorResults: [
    {
      evaluatorId: "judge",
      evaluatorName: "Judge",
      status: "processed" as const,
      score: passed ? 1 : 0,
      passed,
    },
  ],
});

const data: BatchEvaluationData = {
  runId: "run-1",
  experimentId: "exp-1",
  projectId: "proj-1",
  createdAt: 0,
  datasetColumns: [{ name: "question", hasImages: false }],
  targetColumns: [{ id: "t1", name: "Agent", type: "prompt", outputFields: ["output"] }],
  evaluatorIds: ["judge"],
  evaluatorNames: { judge: "Judge" },
  comparisonColumns: [],
  rows: [
    { index: 0, datasetEntry: { question: "refund please" }, targets: { t1: target(true, "ok") } },
    { index: 1, datasetEntry: { question: "where is it" }, targets: { t1: target(false, "no") } },
    { index: 2, datasetEntry: { question: "refund now" }, targets: { t1: target(false, "nah") } },
  ],
};

const Table = () => {
  const rowView = useResultRowView();
  return <BatchEvaluationResultsTable data={data} rowView={rowView} disableVirtualization />;
};

const shownQuestions = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");

describe("results table sort and filter", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  /** @scenario "The sort and filter button shows on the header and stays marked while it acts" */
  it("filters a dataset column from its header and shows the filter as a chip", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<Table />);
    expect(screen.getByTestId("result-row-count")).toHaveTextContent("3 rows");

    await user.click(screen.getByRole("button", { name: "Sort and filter question" }));
    await user.type(await screen.findByLabelText("question contains"), "refund");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(
      await screen.findByRole("button", { name: "Sort and filter question (filtered)" }),
    ).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("result-row-count")).toHaveTextContent("2 of 3 rows");
    expect(shownQuestions().every((text) => text.includes("refund"))).toBe(true);

    await user.click(screen.getByLabelText('Remove filter question contains "refund"'));
    await waitFor(() => expect(screen.getByTestId("result-row-count")).toHaveTextContent("3 rows"));
  });

  /** @scenario "Filtering a target column by an evaluator's outcome from its header" */
  it("filters a target column to the rows its evaluator failed", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<Table />);

    await user.click(screen.getByRole("button", { name: "Sort and filter Agent" }));
    await user.selectOptions(await screen.findByLabelText("Judge outcome"), "failed");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(screen.getByTestId("result-row-count")).toHaveTextContent("2 of 3 rows"),
    );
    expect(shownQuestions().some((text) => text.includes("refund please"))).toBe(false);
  });
});

const verdict = (rowIndex: number, value: "up" | "down"): FeedbackEntry => ({
  id: `fb-${rowIndex}`,
  rowIndex,
  targetId: "t1",
  traceId: null,
  runId: "run-1",
  verdict: value,
  comment: null,
  author: { id: "user-1", name: "Reviewer" },
  createdAt: 0,
  updatedAt: 0,
  isStoredInRun: true,
  isOwn: false,
});

const feedback: ResultFeedbackHandle = {
  index: indexFeedback({ entries: [verdict(0, "up"), verdict(1, "down")], storedOnly: true }),
  mayRate: true,
  readError: null,
  retryRead: () => undefined,
  rate: async () => true,
  remove: async () => undefined,
};

const RatedTable = () => {
  const rowView = useResultRowView();
  return (
    <ResultFeedbackProvider value={feedback}>
      <BatchEvaluationResultsTable
        data={data}
        rowView={rowView}
        renderFeedback={() => null}
        disableVirtualization
      />
    </ResultFeedbackProvider>
  );
};

describe("results table rating filter", () => {
  beforeEach(cleanup);
  afterEach(cleanup);

  /** @scenario "Filtering a target column by people's thumbs from its header" */
  it("filters a target column to the outputs rated thumbs down", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<RatedTable />);

    await user.click(screen.getByRole("button", { name: "Sort and filter Agent" }));
    await user.selectOptions(await screen.findByLabelText("Agent rating"), "down");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(screen.getByTestId("result-row-count")).toHaveTextContent("1 of 3 rows"),
    );
    expect(shownQuestions()).toHaveLength(1);
    expect(shownQuestions()[0]).toContain("where is it");
    expect(screen.getByLabelText("Remove filter Agent rating Thumbs down")).toBeInTheDocument();
  });
});

const failedOnly: ResultRowView = { ...EMPTY_ROW_VIEW, failedOnly: true };

const renderMenu = (view: ResultRowView = failedOnly) =>
  renderWithDesignSystem(
    <ResultsExportMenu data={data} experimentName="Support" projectId="proj-1" view={view} />,
  );

describe("results export menu", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  /** @scenario "The Export menu offers CSV, adding to a dataset and creating a dataset" */
  it("offers the three exports, each naming the rows the filters keep", async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByTestId("results-export-menu"));

    expect(await screen.findByTestId("results-export-csv")).toHaveTextContent(
      "Download CSV (2 rows)",
    );
    expect(screen.getByTestId("results-export-add-to-dataset")).toHaveTextContent(
      "Add 2 rows to a dataset",
    );
    expect(screen.getByTestId("results-export-create-dataset")).toHaveTextContent(
      "Create a dataset from 2 rows",
    );
    expect(screen.getByText("Exports the 2 rows your filters keep")).toBeInTheDocument();
  });

  /** @scenario "Download CSV writes only the rows the filters keep" */
  it("downloads a CSV of the kept rows in the table's order", async () => {
    const user = userEvent.setup();
    renderMenu({
      ...failedOnly,
      sort: { column: { kind: "dataset", column: "question" }, field: "value", direction: "asc" },
    });
    await user.click(screen.getByTestId("results-export-menu"));
    await user.click(await screen.findByTestId("results-export-csv"));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalledTimes(1));
    const [exported] = downloadCsv.mock.calls[0] as [BatchEvaluationData];
    expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual([
      "refund now",
      "where is it",
    ]);
  });

  /** @scenario "Create dataset from results opens the dataset drawer filled with the results" */
  it("opens dataset's create drawer with the results as columns and records", async () => {
    const user = userEvent.setup();
    renderMenu(EMPTY_ROW_VIEW);
    await user.click(screen.getByTestId("results-export-menu"));
    await user.click(await screen.findByTestId("results-export-create-dataset"));

    expect(openDrawer).toHaveBeenCalledWith("addOrEditDataset", expect.anything());
    const props = openDrawer.mock.calls[0]?.[1] as {
      datasetToSave: {
        name: string;
        columnTypes: { name: string }[];
        datasetRecords: Record<string, unknown>[];
      };
    };
    expect(props.datasetToSave.name).toBe("Support results");
    expect(props.datasetToSave.columnTypes.map((c) => c.name)).toEqual([
      "question",
      "output",
      "judge_score",
      "judge_passed",
    ]);
    expect(props.datasetToSave.datasetRecords).toHaveLength(3);
    expect(props.datasetToSave.datasetRecords[0]).toMatchObject({
      question: "refund please",
      output: "ok",
      judge_passed: true,
    });
  });

  /** @scenario "Add to existing dataset maps result columns onto the picked dataset" */
  it("adds the kept rows to the picked dataset through the suggested mapping", async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByTestId("results-export-menu"));
    await user.click(await screen.findByTestId("results-export-add-to-dataset"));

    expect(openDrawer).toHaveBeenCalledWith("selectDataset", expect.anything());
    const picker = openDrawer.mock.calls[0]?.[1] as
      | { onSelect: (dataset: unknown) => void }
      | undefined;
    picker?.onSelect({
      datasetId: "ds-1",
      name: "Golden set",
      columnTypes: [
        { name: "question", type: "string" },
        { name: "expected_output", type: "string" },
      ],
    });

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Result column for question")).toHaveValue("question");
    await user.click(within(dialog).getByTestId("add-results-to-dataset-confirm"));

    await waitFor(() => expect(createRecords).toHaveBeenCalledTimes(1));
    const input = createRecords.mock.calls[0]?.[0];
    expect(input?.datasetId).toBe("ds-1");
    expect(input?.entries.map((entry) => entry.question)).toEqual(["where is it", "refund now"]);
    expect(input?.entries[0]).toMatchObject({ expected_output: "" });
  });
});

describe("export follows the table", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  /** @scenario "The export takes the rows a rating filter keeps" */
  it("names the rows a thumbs down filter keeps and stays enabled", async () => {
    const user = userEvent.setup();
    const thumbsDown: ResultRowView = {
      ...EMPTY_ROW_VIEW,
      filters: [{ column: { kind: "rating", targetId: "t1" }, type: "outcome", outcome: "down" }],
    };
    renderWithDesignSystem(
      <ResultFeedbackProvider value={feedback}>
        <ResultsExportMenu
          data={data}
          experimentName="Support"
          projectId="proj-1"
          view={thumbsDown}
        />
      </ResultFeedbackProvider>,
    );
    const trigger = screen.getByTestId("results-export-menu");
    expect(trigger).toBeEnabled();
    await user.click(trigger);
    expect(await screen.findByTestId("results-export-csv")).toHaveTextContent(
      "Download CSV (1 row)",
    );
  });

  describe("given the ratings changed after the table loaded them", () => {
    const thumbsDown: ResultRowView = {
      ...EMPTY_ROW_VIEW,
      filters: [{ column: { kind: "rating", targetId: "t1" }, type: "outcome", outcome: "down" }],
    };
    const downloadUnderThumbsDown = async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(
        <ResultFeedbackProvider value={feedback}>
          <ResultsExportMenu
            data={data}
            experimentName="Support"
            projectId="proj-1"
            view={thumbsDown}
          />
        </ResultFeedbackProvider>,
      );
      await user.click(screen.getByTestId("results-export-menu"));
      await user.click(await screen.findByTestId("results-export-csv"));
      await waitFor(() => expect(downloadCsv).toHaveBeenCalledTimes(1));
      return downloadCsv.mock.calls[0] as [
        BatchEvaluationData,
        string,
        { feedback?: FeedbackIndex },
      ];
    };
    afterEach(() => {
      exportFeedback.current = undefined;
    });

    /** @scenario "A CSV picks its rows by the same ratings it writes" */
    it("picks the rows by the ratings it writes", async () => {
      const fresh = indexFeedback({ entries: [verdict(2, "down")], storedOnly: true });
      exportFeedback.current = { index: fresh, isTruncated: false };

      const [exported, , options] = await downloadUnderThumbsDown();

      expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual(["refund now"]);
      expect(options.feedback).toBe(fresh);
    });

    /** @scenario "A CSV picks its rows by the same ratings it writes" */
    it("keeps the table's rows and leaves the ratings out when the read holds only the newest", async () => {
      const partial = indexFeedback({ entries: [verdict(2, "down")], storedOnly: true });
      exportFeedback.current = { index: partial, isTruncated: true };

      const [exported, , options] = await downloadUnderThumbsDown();

      expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual(["where is it"]);
      expect(options.feedback).toBeUndefined();
    });

    /** @scenario "A CSV picks its rows by the same ratings it writes" */
    it("keeps the table's rows and leaves the ratings out when they cannot be read", async () => {
      const [exported, , options] = await downloadUnderThumbsDown();

      expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual(["where is it"]);
      expect(options.feedback).toBeUndefined();
    });
  });

  /** @scenario "While comparing, the export takes the rows the comparison keeps" */
  it("exports the shown run's rows that the comparison keeps, in its order", async () => {
    const user = userEvent.setup();
    const allPassed: BatchEvaluationData = {
      ...data,
      runId: "run-2",
      rows: data.rows.map((row) => ({ ...row, targets: { t1: target(true, "fine") } })),
    };
    const comparisonData: ComparisonRunData[] = [
      { runId: "run-2", runName: "B", color: "blue", data: allPassed, isLoading: false },
      { runId: "run-1", runName: "A", color: "red", data, isLoading: false },
    ];
    renderWithDesignSystem(
      <ResultsExportMenu
        data={allPassed}
        experimentName="Support"
        projectId="proj-1"
        view={failedOnly}
        comparisonData={comparisonData}
      />,
    );
    await user.click(screen.getByTestId("results-export-menu"));
    await user.click(await screen.findByTestId("results-export-csv"));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalledTimes(1));
    const [exported] = downloadCsv.mock.calls[0] as [BatchEvaluationData];
    expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual([
      "where is it",
      "refund now",
    ]);
    expect(exported.rows.every((row) => row.targets.t1?.evaluatorResults[0]?.passed)).toBe(true);
  });

  /** @scenario "While comparing, the export takes the rows the comparison keeps" */
  it("exports a grouped comparison in the groups' order", async () => {
    const user = userEvent.setup();
    const topics = ["billing", "account", "billing"];
    const withTopics = (run: BatchEvaluationData): BatchEvaluationData => ({
      ...run,
      rows: run.rows.map((row, index) => ({
        ...row,
        datasetEntry: { ...row.datasetEntry, topic: topics[index] },
      })),
    });
    const runA = withTopics(data);
    const runB = withTopics({ ...data, runId: "run-2" });
    renderWithDesignSystem(
      <ResultsExportMenu
        data={runA}
        experimentName="Support"
        projectId="proj-1"
        view={EMPTY_ROW_VIEW}
        groupBy="topic"
        comparisonData={[
          { runId: "run-1", runName: "A", color: "red", data: runA, isLoading: false },
          { runId: "run-2", runName: "B", color: "blue", data: runB, isLoading: false },
        ]}
      />,
    );
    await user.click(screen.getByTestId("results-export-menu"));
    await user.click(await screen.findByTestId("results-export-csv"));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalledTimes(1));
    const [exported] = downloadCsv.mock.calls[0] as [BatchEvaluationData];
    expect(exported.rows.map((row) => row.datasetEntry.question)).toEqual([
      "where is it",
      "refund please",
      "refund now",
    ]);
  });

  /** @scenario "Compare mode with one run left exports that run as the table shows it" */
  it("exports the one selected run as a single run's table keeps it", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(
      <ResultsExportMenu
        data={data}
        experimentName="Support"
        projectId="proj-1"
        view={failedOnly}
        comparisonData={[{ runId: "run-1", runName: "A", color: "red", data, isLoading: false }]}
      />,
    );
    await user.click(screen.getByTestId("results-export-menu"));
    expect(await screen.findByTestId("results-export-csv")).toHaveTextContent(
      "Download CSV (2 rows)",
    );
  });

  /** @scenario "Adding to a dataset that fails partway adds only the missing rows on retry" */
  it("removes the failed request's ids before it sends the rows again", async () => {
    writes.length = 0;
    const { result } = renderHook(() => useResultsDatasetExport({ projectId: "proj-1" }));
    await result.current.addRecords({
      datasetId: "ds-1",
      entries: [{ id: "record-2", q: "again" }],
      unconfirmedIds: ["record-2"],
      onSaved: () => undefined,
    });
    expect(writes).toEqual(["delete", "create"]);
    expect(deleteRecords.mock.calls[0]?.[0].recordIds).toEqual(["record-2"]);
  });

  /** @scenario "Adding to a dataset that fails partway adds only the missing rows on retry" */
  it("says what was saved and sends only the rest, with the same record ids", async () => {
    const user = userEvent.setup();
    const sent: DatasetEntry[][] = [];
    const unconfirmed: string[][] = [];
    const onAdd = vi.fn(
      async ({
        entries,
        unconfirmedIds,
        onSaved,
      }: {
        entries: DatasetEntry[];
        unconfirmedIds: string[];
        onSaved: (count: number) => void;
      }) => {
        sent.push(entries);
        unconfirmed.push(unconfirmedIds);
        if (sent.length > 1) return;
        onSaved(1_000);
        throw new Error("the second request failed");
      },
    );
    renderWithDesignSystem(
      <AddResultsToDatasetDialog
        dataset={{
          datasetId: "ds-1",
          name: "Golden set",
          columnTypes: [{ name: "q", type: "string" }],
        }}
        exported={{
          columns: [{ name: "q", type: "string" }],
          records: Array.from({ length: 1_001 }, (_, index) => ({ q: `question ${index}` })),
        }}
        onAdd={onAdd}
        onClose={() => undefined}
      />,
    );

    await user.click(screen.getByTestId("add-results-to-dataset-confirm"));
    expect(await screen.findByTestId("add-results-partial")).toHaveTextContent(
      "1000 rows of 1001 are already in Golden set",
    );
    expect(screen.getByLabelText("Result column for q")).toBeDisabled();

    await user.click(screen.getByTestId("add-results-to-dataset-confirm"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(2));
    expect(sent[1]).toHaveLength(1);
    expect(sent[1]?.[0]).toEqual(sent[0]?.[1_000]);
    expect(unconfirmed).toEqual([[], [sent[0]?.[1_000]?.id]]);
  });
});
