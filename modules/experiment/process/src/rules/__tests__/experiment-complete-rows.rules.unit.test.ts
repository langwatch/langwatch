/** Saves of the stored run over a board without trace ids: complete ones, and some cut short. */
import type { PersistedResults } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import type { ComparisonLimit } from "../experiment-comparison-limit.rules.ts";
import { rowsByColumn } from "../experiment-result-rows.rules.ts";
import { comparedColumns, saveContext } from "../experiment-save-context.rules.ts";
import { holdsAmbiguousRow } from "../experiment-unidentified-rows.rules.ts";
import {
  asStored,
  boardWith,
  EMPTY,
  FAILURE,
  PLACEHOLDER,
  REFUSED,
} from "./experiment-board-acceptance.fixture.ts";

type Verdict = Record<string, unknown>;
type Cell = {
  output?: unknown;
  metadata?: PersistedResults["targetMetadata"][string][number];
  verdicts?: Record<string, Verdict | null>;
};
type Columns = Cell[][];
type Change = (columns: Columns) => Columns;

const resultsIn = (columns: Columns): PersistedResults => {
  const each = <Value>(pick: (rows: Cell[]) => Value) =>
    Object.fromEntries(columns.map((rows, at) => [`column-${at}`, pick(rows)]));
  return {
    ...EMPTY,
    runId: "run-1",
    targetOutputs: each((rows) => rows.map(({ output }) => output ?? null)),
    targetMetadata: each((rows) => rows.map(({ metadata }) => metadata ?? null)),
    evaluatorResults: each((rows) => {
      const names = new Set(rows.flatMap(({ verdicts = {} }) => Object.keys(verdicts)));
      const verdictsBy = (name: string) => rows.map(({ verdicts }) => verdicts?.[name] ?? null);
      return Object.fromEntries([...names].map((name) => [name, verdictsBy(name)]));
    }),
  };
};

const savedOver = ({ stored, sent }: { stored: Columns; sent: Columns }) =>
  acceptedBoard({ sent: boardWith(resultsIn(sent)), stored: boardWith(resultsIn(stored)) });

/** How many values are read to look a row up, on top of reading the board once. */
const valuesReadPerRow = ({ stored, sent }: { stored: Columns; sent: Columns }): number => {
  let counted = 0;
  const count = (values: number): void => {
    counted += values;
  };
  const limit: ComparisonLimit = { count, counterFor: () => count, isPassed: () => false };
  const held = rowsByColumn(resultsIn(stored));
  const plain = new Set(stored.map((_rows, at) => `column-${at}`));
  const columns = comparedColumns({ sent: rowsByColumn(resultsIn(sent)), held, plain });
  const { displaced } = saveContext({ held, columns, isNamedRun: true, isOtherRun: false });
  holdsAmbiguousRow({ columns: [...columns.values()], displaced, limit });
  return counted / sent.flat().length;
};

const eachCell =
  (change: (cell: Cell, place: { row: number; column: number }) => Cell): Change =>
  (columns) =>
    columns.map((rows, column) => rows.map((cell, row) => change(cell, { row, column })));
const withVerdict = (name: string, verdictOf: (row: number) => Verdict | null): Change =>
  eachCell((cell, { row }) => ({
    ...cell,
    verdicts: { ...cell.verdicts, [name]: verdictOf(row) },
  }));
const withoutTopRow: Change = (columns) => columns.map((rows) => rows.slice(1));
const inFirstColumn =
  (change: Change): Change =>
  ([first = [], ...others]) => [...change([first]), ...others];

const FIELDS = Array.from({ length: 9 }, (_none, at) => at);
/** One run's results: five columns of ten fields, with three evaluators. */
const boardOfRun = ({ said, rows = 100 }: { said: string; rows?: number }): Columns =>
  Array.from({ length: 5 }, (_none, column) =>
    Array.from({ length: rows }, (_row, row) => ({
      output: {
        ...Object.fromEntries(FIELDS.map((at) => [`field-${at}`, (row + at) % 7])),
        reply: `${said} ${row} of ${column}`,
      },
      metadata: { duration: row, cost: row / 1000 },
      verdicts: Object.fromEntries(
        ["first", "second", "third"].map((name) => [
          name,
          {
            status: "processed",
            passed: row % 2 === 0,
            details: `${name} about ${row}`,
            cost: { currency: "USD", amount: row / 1000 },
          },
        ]),
      ),
    })),
  );

describe("given an old board of five columns without trace ids", () => {
  const BOARD = boardOfRun({ said: "Answer" });
  const NEXT = boardOfRun({ said: "New" });
  const again: Change = eachCell((_cell, { row, column }) => ({ ...NEXT[column]?.[row] }));
  const traced: Change = eachCell((cell, { row, column }) => ({
    ...cell,
    metadata: { ...cell.metadata, traceId: `trace-${column}-${row}` },
  }));
  const failedAt = (time: string) =>
    withVerdict("third", (row) => ({ status: "error", details: `Failed at ${time}:${row}` }));
  const running = withVerdict("third", () => ({ status: "running" }));
  const withoutThird = eachCell(({ verdicts: { third: _third, ...verdicts } = {}, ...cell }) => ({
    ...cell,
    verdicts,
  }));

  /** @scenario "A complete save of an old board is accepted however large it is" */
  it.each<{ change: string; before?: Change; after: Change }>([
    { change: "every result is replaced", after: again },
    { change: "every result is replaced by a traced one", after: (from) => traced(again(from)) },
    { change: "one column is emptied for a new run", after: inFirstColumn(eachCell(() => ({}))) },
    { change: "one column is run again", after: inFirstColumn(again) },
    {
      change: "half of an emptied column is filled",
      before: inFirstColumn(eachCell(() => ({}))),
      after: inFirstColumn((from) =>
        eachCell((cell, { row }) => (row % 2 === 0 ? cell : {}))(traced(again(from))),
      ),
    },
    { change: "an evaluator is added", after: withVerdict("fourth", () => ({ passed: true })) },
    { change: "an evaluator is cleared", after: withVerdict("third", () => null) },
    { change: "an evaluator starts to run again", after: running },
    { change: "an evaluator answers", before: running, after: (from) => from },
    { change: "an evaluator fails again", before: failedAt("09"), after: failedAt("10") },
    { change: "the top row is deleted", after: withoutTopRow },
    {
      change: "the top row is deleted and a column run again",
      after: (from) => inFirstColumn(again)(withoutTopRow(from)),
    },
    {
      change: "the top row is deleted and an evaluator removed",
      after: (from) => withoutTopRow(withoutThird(from)),
    },
  ])("saves it when $change, and reads each row a few times", ({ before, after }) => {
    const stored = before ? before(BOARD) : BOARD;
    const sent = after(BOARD);

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
    // A save may read five million: 100 for each of 50,000 results.
    expect(valuesReadPerRow({ stored, sent })).toBeLessThan(100);
  });
});

describe("given rows of two outputs, told apart by pass or fail evaluators only", () => {
  /** The same answers each time, and no pattern in them. */
  const isPassed = ({ row, evaluator }: { row: number; evaluator: number }): boolean =>
    Math.floor(Math.abs(Math.sin(row * 97 + evaluator * 13)) * 1000) % 2 === 0;
  const boardOf = ({ rows, evaluators }: { rows: number; evaluators: number }): Columns => [
    Array.from({ length: rows }, (_none, row) => ({
      output: row % 2 === 0 ? "Yes" : "No",
      metadata: { duration: 5 },
      verdicts: Object.fromEntries(
        Array.from({ length: evaluators }, (_evaluator, evaluator) => [
          `check-${evaluator}`,
          { status: "processed", passed: isPassed({ row, evaluator }) },
        ]),
      ),
    })),
  ];

  /** @scenario "A complete row is saved however many stored rows look like it" */
  it.each([
    { rows: 440, evaluators: 9 },
    { rows: 2000, evaluators: 9 },
    { rows: 500, evaluators: 12 },
  ])("saves $rows rows with one of $evaluators evaluators cleared", ({ rows, evaluators }) => {
    const stored = boardOf({ rows, evaluators });
    const sent = withVerdict("check-0", () => null)(stored);

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
    // Each row looks like a few hundred others by any one evaluator.
    expect(valuesReadPerRow({ stored, sent })).toBeLessThan(100);
  });
});

describe("given stored rows that hold costs and explanations unevenly", () => {
  const cost = { currency: "USD", amount: 0.003 };
  const STORED: Columns = [
    [
      { output: "Yes", verdicts: { exact: { status: "processed", passed: true } } },
      {
        output: "Yes",
        metadata: { duration: 5, cost: 0.02 },
        verdicts: { exact: { status: "processed", passed: true, cost, reason: "Matches" } },
      },
      {
        output: "Yes",
        metadata: { duration: 6 },
        verdicts: { exact: { status: "processed", passed: true, usage: { tokens: 3, cost } } },
      },
      {
        output: "No",
        verdicts: {
          exact: {
            status: "error",
            details: "Timed out",
            traceback: ["at 1"],
            domainError: FAILURE,
          },
        },
      },
    ],
  ];
  const cellAt = (at: number): Cell => STORED[0]?.[at] ?? {};
  const verdictAt = (at: number): Verdict => cellAt(at).verdicts?.exact ?? {};
  const cutAt = (at: number, cut: Cell): Change =>
    inFirstColumn(eachCell((cell, { row }) => (row === at ? { ...cell, ...cut } : cell)));

  /** @scenario "An incomplete row among uneven ones refuses the save" */
  it.each<{ cut: string; change: Change }>([
    { cut: "its cost only", change: cutAt(1, { metadata: { duration: 5 } }) },
    {
      cut: "a verdict's cost, its explanation kept",
      change: cutAt(1, { verdicts: { exact: { ...verdictAt(1), cost: undefined } } }),
    },
    {
      cut: "a verdict's explanation, its cost kept",
      change: cutAt(1, { verdicts: { exact: { ...verdictAt(1), reason: undefined } } }),
    },
    {
      cut: "a cost inside what a verdict used",
      change: cutAt(2, { verdicts: { exact: { ...verdictAt(2), usage: { tokens: 3 } } } }),
    },
    {
      cut: "the code and the trace of a failure",
      change: cutAt(3, {
        verdicts: { exact: { status: "error", details: "Failed", traceback: [] } },
      }),
    },
    { cut: "its text", change: cutAt(1, { output: PLACEHOLDER }) },
  ])("refuses a moved row without $cut", ({ change }) => {
    expect(savedOver({ stored: STORED, sent: withoutTopRow(change(STORED)) })).toEqual(REFUSED);
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves them when they move whole", () => {
    const sent = withoutTopRow(STORED);

    expect(asStored(savedOver({ stored: STORED, sent }))).toEqual(resultsIn(sent));
  });

  /** @scenario "An incomplete row among uneven ones refuses the save" */
  it("refuses one row without its cost in a board run again", () => {
    const stored = boardOfRun({ said: "Answer", rows: 20 });
    const [moved = {}] = stored[4]?.slice(-1) ?? [];
    const [first = [], ...others] = boardOfRun({ said: "New", rows: 20 });
    const sent = [[{ ...moved, metadata: { duration: 19 } }, ...first.slice(1)], ...others];

    expect(savedOver({ stored, sent })).toEqual(REFUSED);
  });
});
