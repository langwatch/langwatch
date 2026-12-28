import { describe, expect, it } from "vitest";

import { resolveDraft, draftOf } from "../batch-evaluation-results.column-filter-draft.ts";
import {
  autoMapColumns,
  recordsForDataset,
  resultsAsDataset,
} from "../batch-evaluation-results.dataset-export.ts";
import {
  bucketByGroup,
  viewComparisonPositions,
  withoutRatings,
} from "../batch-evaluation-results.row-selection.ts";
import {
  ANY_CHECK_FAILED,
  applyRowView,
  EMPTY_ROW_VIEW,
  type ResultRowView,
  type CellRating,
  type ViewEvaluatorCell,
  type ViewRow,
  withRatings,
} from "../batch-evaluation-results.row-view.ts";
import { parseJsonPath } from "../json-path.ts";

type Row = ViewRow & { id: string };

const evaluator = (overrides: Partial<ViewEvaluatorCell> = {}): ViewEvaluatorCell => ({
  evaluatorId: "judge",
  evaluatorName: "Judge",
  status: "processed",
  ...overrides,
});

const row = ({
  id,
  entry = {},
  output = null,
  error = null,
  cost = null,
  evaluations = [],
}: {
  id: string;
  entry?: Record<string, unknown>;
  output?: unknown;
  error?: string | null;
  cost?: number | null;
  evaluations?: ViewEvaluatorCell[];
}): Row => ({
  id,
  datasetEntry: entry,
  targets: {
    t1: { output, cost, duration: null, error, evaluatorResults: evaluations },
  },
});

const ids = (rows: Row[]) => rows.map((r) => r.id);

const view = (overrides: Partial<ResultRowView>): ResultRowView => ({
  ...EMPTY_ROW_VIEW,
  ...overrides,
});

const apply = (rows: Row[], v: ResultRowView) =>
  ids(applyRowView({ items: rows, view: v, rowsOf: (r) => [r] }));

describe("sorting result rows", () => {
  /** @scenario "Sorting a column orders rows by its values and keeps blank cells last" */
  it("orders by value either way and keeps blanks last", () => {
    const rows = [
      row({ id: "a", entry: { score: 0.2 } }),
      row({ id: "blank", entry: {} }),
      row({ id: "c", entry: { score: "0.9" } }),
      row({ id: "d", entry: { score: 0.5 } }),
    ];
    const column = { kind: "dataset" as const, column: "score" };
    expect(apply(rows, view({ sort: { column, field: "value", direction: "asc" } }))).toEqual([
      "a",
      "d",
      "c",
      "blank",
    ]);
    expect(apply(rows, view({ sort: { column, field: "value", direction: "desc" } }))).toEqual([
      "c",
      "d",
      "a",
      "blank",
    ]);
    const named = [
      row({ id: "10", entry: { name: "item 10" } }),
      row({ id: "2", entry: { name: "item 2" } }),
    ];
    expect(
      apply(
        named,
        view({
          sort: { column: { kind: "dataset", column: "name" }, field: "value", direction: "asc" },
        }),
      ),
    ).toEqual(["2", "10"]);
  });

  /** @scenario "A row's cost sort counts its evaluations, as its badge does" */
  it("sorts a target by its cost plus its evaluations' cost, rows with no cost last", () => {
    const rows = [
      row({ id: "a", cost: 0.002, evaluations: [evaluator({ cost: 0.02 })] }),
      row({ id: "b", cost: 0.01, evaluations: [evaluator({ cost: 0.001 })] }),
      row({ id: "c" }),
    ];

    expect(
      apply(
        rows,
        view({
          sort: { column: { kind: "target", targetId: "t1" }, field: "cost", direction: "asc" },
        }),
      ),
    ).toEqual(["b", "a", "c"]);
  });

  /** @scenario "A target column sorts by output, cost, duration or an evaluator's score" */
  it("sorts a target by cost and by an evaluator's score", () => {
    const rows = [
      row({ id: "a", cost: 0.3, evaluations: [evaluator({ score: 0.1 })] }),
      row({ id: "b", cost: 0.1, evaluations: [evaluator({ score: 0.9 })] }),
    ];
    expect(
      apply(
        rows,
        view({
          sort: { column: { kind: "target", targetId: "t1" }, field: "cost", direction: "asc" },
        }),
      ),
    ).toEqual(["b", "a"]);
    expect(
      apply(
        rows,
        view({
          sort: {
            column: { kind: "evaluator", targetId: "t1", evaluatorId: "judge" },
            field: "score",
            direction: "desc",
          },
        }),
      ),
    ).toEqual(["b", "a"]);
  });
});

describe("filtering result rows", () => {
  /** @scenario "A dataset column filters rows by the text it contains" */
  it("keeps rows whose cell contains the text, in any case", () => {
    const rows = [
      row({ id: "a", entry: { question: "Can I get a REFUND?" } }),
      row({ id: "b", entry: { question: "Where is my order?" } }),
    ];
    const filters = [
      {
        column: { kind: "dataset" as const, column: "question" },
        type: "contains" as const,
        text: "refund",
      },
    ];
    expect(apply(rows, view({ filters }))).toEqual(["a"]);
  });

  /** @scenario "A column filters rows by a value at a JSON path" */
  it("matches values at a JSON path, in objects and in JSON text", () => {
    const rows = [
      row({ id: "a", output: { answer: { score: 1 }, tags: ["billing", "urgent"] } }),
      row({
        id: "b",
        output: JSON.stringify({ answer: { score: 0 }, address: { city: "Lisbon" } }),
      }),
      row({ id: "c", output: "plain text" }),
    ];
    const column = { kind: "target" as const, targetId: "t1" };
    const byPath = (path: string, operator: "exists" | "equals" | "contains", value = "") =>
      apply(rows, view({ filters: [{ column, type: "jsonPath", path, operator, value }] }));
    expect(byPath("$.answer.score", "equals", "1")).toEqual(["a"]);
    expect(byPath("$.tags[*]", "contains", "bill")).toEqual(["a"]);
    expect(byPath("$..city", "exists")).toEqual(["b"]);
    expect(byPath("answer.score", "exists")).toEqual(["a", "b"]);
    const bracketed = [row({ id: "d", output: { "a]b": 1 } }), row({ id: "e", output: {} })];
    const quotedKey = {
      column,
      type: "jsonPath" as const,
      path: "$['a]b']",
      operator: "equals" as const,
      value: "1",
    };
    expect(apply(bracketed, view({ filters: [quotedKey] }))).toEqual(["d"]);
    expect(parseJsonPath("$['a]b'").ok).toBe(false);
  });

  /** @scenario "A JSON path that does not parse is refused with the reason" */
  it("refuses a path that does not parse and applies nothing", () => {
    expect(parseJsonPath("$.answer[").ok).toBe(false);
    const column = { kind: "dataset" as const, column: "output" };
    const draft = { ...draftOf({ view: EMPTY_ROW_VIEW, column, evaluatorIds: [] }) };
    const result = resolveDraft({ column, draft: { ...draft, path: "$.answer[" } });
    expect(result).toMatchObject({ ok: false, errors: { path: expect.stringMatching(/\]/) } });
  });

  /** @scenario "An evaluator filters rows by outcome, score range and label" */
  it("filters an evaluator by outcome, score range and label", () => {
    const rows = [
      row({ id: "pass", evaluations: [evaluator({ passed: true, score: 0.9, label: "safe" })] }),
      row({ id: "fail", evaluations: [evaluator({ passed: false, score: 0.2, label: "toxic" })] }),
      row({ id: "error", evaluations: [evaluator({ status: "error" })] }),
      row({ id: "skip", evaluations: [evaluator({ status: "skipped" })] }),
    ];
    const column = { kind: "evaluator" as const, targetId: "t1", evaluatorId: "judge" };
    expect(
      apply(rows, view({ filters: [{ column, type: "outcome", outcome: "failed" }] })),
    ).toEqual(["fail"]);
    expect(apply(rows, view({ filters: [{ column, type: "score", min: 0.5, max: 1 }] }))).toEqual([
      "pass",
    ]);
    expect(apply(rows, view({ filters: [{ column, type: "label", label: "Toxic" }] }))).toEqual([
      "fail",
    ]);
    const together = (label: string) =>
      apply(
        rows,
        view({
          filters: [
            { column, type: "outcome", outcome: "failed" },
            { column, type: "score", min: 0, max: 0.5 },
            { column, type: "label", label },
          ],
        }),
      );
    expect(together("toxic")).toEqual(["fail"]);
    expect(together("safe")).toEqual([]);
  });

  /** @scenario "A target column filters rows that errored" */
  it("keeps the rows whose target errored", () => {
    const rows = [row({ id: "ok", output: "fine" }), row({ id: "bad", error: "timeout" })];
    const column = { kind: "target" as const, targetId: "t1" };
    expect(apply(rows, view({ filters: [{ column, type: "outcome", outcome: "error" }] }))).toEqual(
      ["bad"],
    );
  });

  /** @scenario "Any check failed keeps the rows with a failed or errored check" */
  it("keeps rows with a failed check, an errored check or an errored target", () => {
    const rows = [
      row({ id: "pass", evaluations: [evaluator({ passed: true })] }),
      row({ id: "fail", evaluations: [evaluator({ passed: false })] }),
      row({ id: "check-error", evaluations: [evaluator({ status: "error" })] }),
      row({ id: "target-error", error: "boom" }),
    ];
    expect(apply(rows, view({ filters: [ANY_CHECK_FAILED] }))).toEqual([
      "fail",
      "check-error",
      "target-error",
    ]);
  });

  /** @scenario "A comparison row is kept when any run's version of it matches" */
  it("keeps a comparison row when one run's version matches", () => {
    const runA = row({ id: "a", evaluations: [evaluator({ passed: true })] });
    const runB = row({ id: "b", evaluations: [evaluator({ passed: false })] });
    const kept = applyRowView({
      items: [{ id: "row-0", runs: [runA, runB] }],
      view: view({ filters: [ANY_CHECK_FAILED] }),
      rowsOf: (item) => item.runs,
    });
    expect(kept.map((item) => item.id)).toEqual(["row-0"]);
  });
});

describe("rating result rows", () => {
  const ratings: Record<string, CellRating | null> = {
    liked: { up: 2, down: 0 },
    disliked: { up: 0, down: 1 },
    split: { up: 1, down: 1 },
    unrated: null,
  };
  const rated = withRatings({
    rows: Object.keys(ratings).map((id) => row({ id, output: id })),
    ratingOf: ({ row: r }) => ratings[r.id] ?? null,
  });
  const column = { kind: "rating" as const, targetId: "t1" };
  const ratedAs = (outcome: string) =>
    apply(rated, view({ filters: [{ column, type: "outcome", outcome }] }));

  /** @scenario "People's thumbs filter and sort a target's rows" */
  it("filters by thumbs, an output rated both ways counting as either", () => {
    expect(ratedAs("up")).toEqual(["liked", "split"]);
    expect(ratedAs("down")).toEqual(["disliked", "split"]);
    expect(ratedAs("none")).toEqual(["unrated"]);
  });

  /** @scenario "People's thumbs filter and sort a target's rows" */
  it("sorts by thumbs up minus thumbs down with unrated rows last", () => {
    const sortBy = (direction: "asc" | "desc") =>
      apply(rated, view({ sort: { column, field: "value", direction } }));
    expect(sortBy("desc")).toEqual(["liked", "split", "disliked", "unrated"]);
    expect(sortBy("asc")).toEqual(["disliked", "split", "liked", "unrated"]);
  });

  /** @scenario "A comparison leaves out rating filters, which apply again on a single run" */
  it("keeps a comparison's rows as if no rating filter or sort were set", () => {
    const runA = [0, 1].map((index) => ({ ...row({ id: `a${index}`, output: "x" }), index }));
    const runB = [0, 1].map((index) => ({ ...row({ id: `b${index}`, output: "y" }), index }));
    const byRating = (outcome: string): ResultRowView =>
      view({
        filters: [{ column, type: "outcome", outcome }],
        sort: { column, field: "value", direction: "asc" },
      });
    expect(viewComparisonPositions({ runs: [runA, runB], view: byRating("up") })).toEqual([0, 1]);
    expect(viewComparisonPositions({ runs: [runA, runB], view: byRating("none") })).toEqual([0, 1]);
    const ratingView = byRating("up");
    expect(withoutRatings(ratingView)).toEqual({ ...ratingView, filters: [], sort: null });
    expect(ratedAs("up")).toEqual(["liked", "split"]);
  });
});

describe("grouping result rows", () => {
  /** @scenario "While comparing, the export takes the rows the comparison keeps" */
  it("buckets rows by a dataset column, groups in order, rows in their order inside a group", () => {
    const items = [
      { id: "a", city: "10" },
      { id: "b", city: "9" },
      { id: "c" },
      { id: "d", city: "10" },
      { id: "e", city: "9" },
    ];

    const groups = bucketByGroup({
      items,
      groupBy: "city",
      entriesOf: (item) => [item],
    });

    expect(groups.map((group) => group.rows.map((row) => row.id))).toEqual([
      ["b", "e"],
      ["a", "d"],
      ["c"],
    ]);
  });
});

describe("results as dataset rows", () => {
  /** @scenario "A result column whose values mix types is exported as text" */
  it("types a mixed column as text and stores every value as text", () => {
    const exported = resultsAsDataset({
      datasetColumns: [],
      targetColumns: [{ id: "t1", name: "GPT", outputFields: ["answer"] }],
      evaluatorNames: {},
      rows: [
        row({ id: "a", output: { answer: 4 } }),
        row({ id: "b", output: { answer: "four" } }),
        row({ id: "c", output: { answer: { value: 4 } } }),
        row({ id: "d", output: {} }),
      ],
    });
    expect(exported.columns).toEqual([{ name: "answer", type: "string" }]);
    expect(exported.records).toEqual([
      { answer: "4" },
      { answer: "four" },
      { answer: '{"value":4}' },
      { answer: null },
    ]);
  });

  /** @scenario "Result columns map onto a dataset's columns by name and type" */
  it("builds columns, matches them by name and stores values by type", () => {
    const exported = resultsAsDataset({
      datasetColumns: [{ name: "input" }],
      targetColumns: [{ id: "t1", name: "GPT", outputFields: ["output"] }],
      evaluatorNames: { judge: "Exact Match" },
      rows: [
        row({
          id: "a",
          entry: { input: "2+2" },
          output: { output: "4" },
          evaluations: [evaluator({ score: 1, passed: true })],
        }),
      ],
    });
    expect(exported.columns).toEqual([
      { name: "input", type: "string" },
      { name: "output", type: "string" },
      { name: "exact_match_score", type: "number" },
      { name: "exact_match_passed", type: "boolean" },
    ]);
    const mapping = autoMapColumns({
      datasetColumns: [{ name: "Input" }, { name: "expected_output" }, { name: "passed" }],
      resultColumns: exported.columns,
    });
    expect(mapping).toEqual({ Input: "input", expected_output: "", passed: "" });
    expect(
      recordsForDataset({
        records: exported.records,
        mapping: { ...mapping, passed: "exact_match_score" },
        columnTypes: [
          { name: "Input", type: "string" },
          { name: "expected_output", type: "string" },
          { name: "passed", type: "string" },
        ],
      }),
    ).toEqual([{ Input: "2+2", expected_output: "", passed: "1" }]);
    expect(
      recordsForDataset({
        records: [{ value: "7" }, { value: "" }, { value: { toString: "x" } }, { value: 3 }],
        mapping: { amount: "value" },
        columnTypes: [{ name: "amount", type: "number" }],
      }),
    ).toEqual([{ amount: 7 }, { amount: null }, { amount: null }, { amount: 3 }]);
  });

  /** @scenario "Exported column names are unique and never a dataset's reserved names" */
  it("renames a reserved name with a suffix and gives repeated names a free suffix", () => {
    const exported = resultsAsDataset({
      datasetColumns: [],
      targetColumns: [{ id: "t1", name: "GPT", outputFields: ["id", "X", "x", "x_2"] }],
      evaluatorNames: {},
      rows: [row({ id: "a", output: { id: "customer-1", X: 1, x: 2, x_2: 3 } })],
    });
    expect(exported.columns.map((column) => column.name)).toEqual(["id_", "x", "x_3", "x_2"]);
    expect(exported.records).toEqual([{ id_: "customer-1", x: 1, x_3: 2, x_2: 3 }]);
  });
});
