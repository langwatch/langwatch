import { describe, expect, it } from "vitest";

import {
  draftOf,
  EMPTY_EVALUATOR_DRAFT,
  nextHeaderSort,
  resolveDraft,
  resolveEvaluatorDraft,
} from "../batch-evaluation-results.column-filter-draft.ts";
import { filterableColumnsOf } from "../batch-evaluation-results.filter-columns.ts";
import {
  ANY_CHECK_FAILED,
  applyRowView,
  describeFilter,
  EMPTY_ROW_VIEW,
  type ResultFilter,
  type ResultRowView,
  type ViewEvaluatorCell,
  type ViewRow,
} from "../batch-evaluation-results.row-view.ts";

type Row = ViewRow & { id: string };

const judge = (overrides: Partial<ViewEvaluatorCell> = {}): ViewEvaluatorCell => ({
  evaluatorId: "judge",
  evaluatorName: "Judge",
  status: "processed",
  ...overrides,
});

const row = (id: string, entry: Record<string, unknown>, evaluations: ViewEvaluatorCell[] = []) =>
  ({
    id,
    datasetEntry: entry,
    targets: {
      t1: { output: null, cost: null, duration: null, error: null, evaluatorResults: evaluations },
    },
  }) satisfies Row;

const apply = (rows: Row[], filters: ResultFilter[]) =>
  applyRowView({ items: rows, view: { ...EMPTY_ROW_VIEW, filters }, rowsOf: (r) => [r] }).map(
    (r) => r.id,
  );

const evaluatorColumn = { kind: "evaluator" as const, targetId: "t1", evaluatorId: "judge" };
const targetColumn = { kind: "target" as const, targetId: "t1" };

describe("evaluator score conditions", () => {
  const rows = [
    row("low", {}, [judge({ score: 0.2 })]),
    row("edge", {}, [judge({ score: 0.4 })]),
    row("high", {}, [judge({ score: 0.9 })]),
    row("none", {}, [judge({ status: "skipped" })]),
  ];
  const scoreFilter = (operator: (typeof EMPTY_EVALUATOR_DRAFT)["scoreOperator"], score: string) =>
    resolveEvaluatorDraft({
      evaluator: evaluatorColumn,
      draft: { ...EMPTY_EVALUATOR_DRAFT, scoreOperator: operator, score, scoreTo: "0.9" },
    }).set;

  /** @scenario "An evaluator's score is compared with <, ≤, >, ≥, = or a range" */
  it("compares a score strictly or inclusively and leaves unscored rows out", () => {
    expect(apply(rows, scoreFilter("lt", "0.4"))).toEqual(["low"]);
    expect(apply(rows, scoreFilter("lte", "0.4"))).toEqual(["low", "edge"]);
    expect(apply(rows, scoreFilter("gt", "0.4"))).toEqual(["high"]);
    expect(apply(rows, scoreFilter("gte", "0.4"))).toEqual(["edge", "high"]);
    expect(apply(rows, scoreFilter("eq", "0.4"))).toEqual(["edge"]);
    expect(apply(rows, scoreFilter("between", "0.3"))).toEqual(["edge", "high"]);
    expect(describeFilter(scoreFilter("lt", "0.4")[0]!)).toBe("score < 0.4");
    expect(describeFilter(scoreFilter("gte", "0.4")[0]!)).toBe("score ≥ 0.4");
  });

  /** @scenario "An evaluator's score is compared with <, ≤, >, ≥, = or a range" */
  it("reads an applied score filter back into the same comparison", () => {
    for (const operator of ["lt", "lte", "gt", "gte", "eq", "between"] as const) {
      const filters = scoreFilter(operator, "0.4");
      const view: ResultRowView = { ...EMPTY_ROW_VIEW, filters };
      const draft = draftOf({ view, column: targetColumn, evaluatorIds: ["judge"] });
      expect(draft.evaluators.judge?.scoreOperator).toBe(operator);
      expect(draft.evaluators.judge?.score).toBe("0.4");
    }
  });

  /** @scenario "A score that is not a number is refused with the reason" */
  it("refuses a score that is not a number or a range that runs backwards", () => {
    const bad = resolveEvaluatorDraft({
      evaluator: evaluatorColumn,
      draft: { ...EMPTY_EVALUATOR_DRAFT, score: "low" },
    });
    expect(bad.error).toMatch(/numbers/);
    expect(bad.set.some((f) => f.type === "score")).toBe(false);
    const backwards = resolveEvaluatorDraft({
      evaluator: evaluatorColumn,
      draft: { ...EMPTY_EVALUATOR_DRAFT, scoreOperator: "between", score: "0.8", scoreTo: "0.2" },
    });
    expect(backwards.error).toMatch(/above/);
  });
});

describe("text conditions", () => {
  const rows = [
    row("refund", { question: "Can I get a REFUND?" }),
    row("order", { question: "Where is my order?" }),
    row("blank", { question: "  " }),
    row("missing", {}),
  ];
  const column = { kind: "dataset" as const, column: "question" };
  const resolved = (textOperator: "contains" | "notContains" | "empty" | "notEmpty") => {
    const draft = draftOf({ view: EMPTY_ROW_VIEW, column, evaluatorIds: [] });
    const result = resolveDraft({ column, draft: { ...draft, textOperator, contains: "refund" } });
    if (!result.ok) throw new Error("draft refused");
    return result.set;
  };

  /** @scenario "A text column filters by contains, does not contain, is empty or is not empty" */
  it("keeps the rows each text condition asks for", () => {
    expect(apply(rows, resolved("contains"))).toEqual(["refund"]);
    expect(apply(rows, resolved("notContains"))).toEqual(["order", "blank", "missing"]);
    expect(apply(rows, resolved("empty"))).toEqual(["blank", "missing"]);
    expect(apply(rows, resolved("notEmpty"))).toEqual(["refund", "order"]);
    expect(describeFilter(resolved("notContains")[0]!)).toBe('does not contain "refund"');
  });
});

describe("the Any check failed preset", () => {
  /** @scenario "Any check failed is a preset in the filter list, not a separate switch" */
  it("is one filter in the list, combined with the others", () => {
    const rows = [
      row("pass", { q: "a" }, [judge({ passed: true })]),
      row("fail-a", { q: "a" }, [judge({ passed: false })]),
      row("fail-b", { q: "b" }, [judge({ status: "error" })]),
    ];
    const onA: ResultFilter = {
      column: { kind: "dataset", column: "q" },
      type: "contains",
      text: "a",
    };
    expect(apply(rows, [ANY_CHECK_FAILED])).toEqual(["fail-a", "fail-b"]);
    expect(apply(rows, [ANY_CHECK_FAILED, onA])).toEqual(["fail-a"]);
    expect(describeFilter(ANY_CHECK_FAILED)).toBe("Any check failed");
  });
});

describe("the header sort button", () => {
  /** @scenario "Clicking a column's name cycles ascending, descending and off" */
  it("cycles ascending, descending, off, and keeps a target's chosen value", () => {
    const column = { kind: "dataset" as const, column: "q" };
    const first = nextHeaderSort({ current: null, column });
    expect(first).toEqual({ column, field: "value", direction: "asc" });
    const second = nextHeaderSort({ current: first, column });
    expect(second?.direction).toBe("desc");
    expect(nextHeaderSort({ current: second, column })).toBeNull();
    const byCost = { column: targetColumn, field: "cost" as const, direction: "asc" as const };
    expect(nextHeaderSort({ current: byCost, column: targetColumn })).toEqual({
      ...byCost,
      direction: "desc",
    });
    expect(nextHeaderSort({ current: byCost, column })).toEqual(first);
  });
});

describe("the + Filter column list", () => {
  /** @scenario "+ Filter offers every dataset column, each output and each evaluator" */
  it("lists dataset columns, outputs and each target's evaluators", () => {
    const columns = filterableColumnsOf({
      datasetColumns: ["input"],
      targets: [{ id: "t1", name: "gpt" }],
      rows: [row("r", {}, [judge({ label: "toxic" })])],
      rated: true,
    });
    expect(columns.map((c) => [c.group, c.label])).toEqual([
      ["Dataset", "input"],
      ["Outputs", "Output"],
      ["Checks", "Judge"],
    ]);
    expect(columns[1]?.rated).toBe(true);
    expect(columns[2]?.evaluator?.labels).toEqual(["toxic"]);
  });
});
