/** Saves of the stored run over a board without trace ids: complete ones, and some cut short. */
import type { PersistedResults } from "@langwatch/experiment-contract";
import { describe, expect, it, vi } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import type { ComparisonLimit } from "../experiment-comparison-limit.rules.ts";
import { completeRowLookup } from "../experiment-complete-rows.rules.ts";
import { type ResultRow, rowsByColumn } from "../experiment-result-rows.rules.ts";
import { rowTexts } from "../experiment-row-texts.rules.ts";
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
const withoutVerdict = (name: string): Change =>
  eachCell(({ verdicts = {}, ...cell }) => ({
    ...cell,
    verdicts: Object.fromEntries(Object.entries(verdicts).filter(([held]) => held !== name)),
  }));
const withoutTopRow: Change = (columns) => columns.map((rows) => rows.slice(1));
const inFirstColumn =
  (change: Change): Change =>
  ([first = [], ...others]) => [...change([first]), ...others];

const FIELDS = Array.from({ length: 9 }, (_none, at) => at);
type RunSize = { said: string; rows?: number; columns?: number };
/** One run's results: five columns, unless told otherwise, of ten fields, with three evaluators. */
const boardOfRun = ({ said, rows = 100, columns = 5 }: RunSize): Columns =>
  Array.from({ length: columns }, (_none, column) =>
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

  /** @scenario "A complete save of a large old board is accepted" */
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
      after: (from) => withoutTopRow(withoutVerdict("third")(from)),
    },
  ])("saves it when $change, and reads each row a few times", ({ before, after }) => {
    const stored = before ? before(BOARD) : BOARD;
    const sent = after(BOARD);

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
    // A save may read five million: 100 for each of 50,000 results.
    expect(valuesReadPerRow({ stored, sent })).toBeLessThan(100);
  });
});

describe("given a board of 200 rows and three columns without trace ids", () => {
  /** @scenario "A complete save of a large old board is accepted" */
  it("saves it when one column is run again", () => {
    const stored = boardOfRun({ said: "Answer", rows: 200, columns: 3 });
    const sent = inFirstColumn(() => boardOfRun({ said: "New", rows: 200, columns: 1 }))(stored);

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
  });
});

describe("given one answer in ten columns, each with a shared evaluator and one of its own", () => {
  const boardLabelled = (said: string): Columns =>
    Array.from({ length: 10 }, (_none, column) =>
      Array.from({ length: 50 }, (_row, row) => ({
        output: "Yes",
        verdicts: { exact: { passed: true }, [`own-${column}`]: { label: `${said} ${row}` } },
      })),
    );

  /** @scenario "A complete save of a large old board is accepted" */
  it("reads each row for its own column only", () => {
    const stored = boardLabelled("Old");
    const sent = boardLabelled("New");

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
    // For 50,000 rows, 20 each is a fifth of the limit.
    expect(valuesReadPerRow({ stored, sent })).toBeLessThan(20);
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

describe("given many rows of two outputs whose verdicts all pass", () => {
  const ROWS = 200;
  const EVALUATORS = Array.from({ length: 8 }, (_none, at) => `check-${at}`);
  type Placed = { row: number; at: number };
  /** The same number from 0 to 999 each time, and no pattern in them. */
  const numberAt = ({ row, at }: Placed): number =>
    Math.floor(Math.abs(Math.sin(row * 97 + at * 13)) * 1_000_000) % 1000;
  const isMissing = (place: Placed): boolean => numberAt({ ...place, row: place.row + ROWS }) < 500;
  const judged = (extraOf: (place: Placed) => Verdict): Columns => [
    Array.from({ length: ROWS }, (_none, row) => ({
      output: row % 2 === 0 ? "Yes" : "No",
      verdicts: Object.fromEntries(
        EVALUATORS.map((name, at) => [
          name,
          { status: "processed", passed: true, ...extraOf({ row, at }) },
        ]),
      ),
    })),
  ];
  const uneven = judged((place) =>
    isMissing(place) ? {} : { cost: { currency: "USD", amount: numberAt(place) / 1000 } },
  );
  const fewCosts = judged((place) => (isMissing(place) ? {} : { cost: numberAt(place) % 3 }));
  const nested = (step: number) =>
    judged(({ row, at }) => ({
      usage: { tokens: 3, cost: at === 0 ? (row + step) / 1_000_000 : 0.001 },
    }));
  const movedWithoutLast: Change = (columns) => withoutTopRow(withoutVerdict("check-7")(columns));

  /** @scenario "A complete save is accepted wherever its costs are" */
  it.each<{ change: string; stored: Columns; sent: Columns }>([
    {
      change: "rows with uneven costs move without an evaluator",
      stored: uneven,
      sent: movedWithoutLast(uneven),
    },
    {
      change: "rows with few different costs move without an evaluator",
      stored: fewCosts,
      sent: movedWithoutLast(fewCosts),
    },
    {
      change: "rows with nested costs move without an evaluator",
      stored: nested(0),
      sent: movedWithoutLast(nested(0)),
    },
    { change: "only nested costs change", stored: nested(0), sent: nested(ROWS) },
  ])("saves it when $change, and reads each row a few times", ({ stored, sent }) => {
    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsIn(sent));
    expect(valuesReadPerRow({ stored, sent })).toBeLessThan(100);
  });
});

describe("given stored rows of many evaluators, and columns of one evaluator each", () => {
  const SIZE = 100;
  let read = 0;
  /** Verdicts that tell how many of them are read, each time they are. */
  class CountedVerdicts extends Map<string, unknown> {
    override get(name: string) {
      read += 1;
      return super.get(name);
    }
    override entries() {
      read += this.size;
      return super.entries();
    }
    override values() {
      read += this.size;
      return super.values();
    }
    override keys() {
      read += this.size;
      return super.keys();
    }
    override [Symbol.iterator]() {
      return this.entries();
    }
  }
  const evaluators = Array.from({ length: SIZE }, (_none, at) => `check-${at}`);
  const rowWith = (verdicts: ResultRow["verdicts"]): ResultRow => ({
    output: "Yes",
    metadata: null,
    error: null,
    verdicts,
    evaluators: new Set(verdicts.keys()),
  });

  /** @scenario "A small save cannot hold up the server" */
  it("reads a few verdicts of each stored row for each column, and counts them", () => {
    const displaced = Array.from({ length: SIZE }, (_none, row) =>
      rowWith(
        new CountedVerdicts(evaluators.map((name, at) => [name, at === 0 ? row : 1] as const)),
      ),
    );
    const columns = evaluators.map((name) => ({
      sent: [rowWith(new Map([[name, 2]]))],
      stored: [],
      isVerdict: false,
      isCopied: [false],
    }));
    let counted = 0;
    const count = (values: number): void => {
      counted += values;
    };
    const limit: ComparisonLimit = { count, counterFor: () => count, isPassed: () => false };
    read = 0;

    // Only the first evaluator gave a 2: to one row, and it is stored whole there.
    expect(holdsAmbiguousRow({ columns, displaced, limit })).toBe(false);
    // Each one is read a few times for the save, never all of a row's for each column.
    expect(read).toBeLessThan(10 * SIZE * SIZE);
    // Each text joined counts as a few values, beside those of the verdict in it.
    expect(counted).toBeGreaterThan(5 * SIZE * SIZE);
  });
});

describe("given stored rows of one answer that failed with a long error", () => {
  const SIZE = 50;
  const rowWith = ({ metadata = null, verdicts }: Partial<ResultRow>): ResultRow => ({
    output: "Yes",
    metadata,
    error: null,
    verdicts: verdicts ?? new Map(),
    evaluators: new Set(verdicts?.keys()),
  });
  /** Just short enough, at about 990 characters, to be looked up as it is. */
  const failure = (row: number) => ({
    ...FAILURE,
    meta: { said: `${"x".repeat(815)}${row}` },
  });
  const failed = (row: number) => rowWith({ metadata: { domainError: failure(row) } });
  const judgedFailed = (row: number) =>
    rowWith({ verdicts: new Map([["check", { status: "error", domainError: failure(row) }]]) });
  const texts = rowTexts({ shortened: (text) => text });

  const lookedUpIn = (displaced: ResultRow[]) => {
    const columns = Array.from({ length: SIZE }, (_none, at) => ({
      sent: [rowWith({ verdicts: new Map([[`check-${at}`, 2]]) })],
      stored: [],
      isVerdict: false,
      isCopied: [false],
    }));
    let counted = 0;
    const count = (values: number): void => {
      counted += values;
    };
    const limit: ComparisonLimit = { count, counterFor: () => count, isPassed: () => false };
    const joining = vi.spyOn(JSON, "stringify");
    const isAmbiguous = holdsAmbiguousRow({ columns, displaced, limit });
    const joined = joining.mock.results.reduce((sum, { value }) => sum + String(value).length, 0);
    joining.mockRestore();
    return { isAmbiguous, counted, joined };
  };

  /** @scenario "A small save cannot hold up the server" */
  it("does not read rows again for each kind of column that has none of their evaluators", () => {
    const displaced = Array.from({ length: SIZE }, (_none, row) => failed(row));
    const { isAmbiguous, counted, joined } = lookedUpIn(displaced);

    expect(isAmbiguous).toBe(false);
    expect(counted).toBeLessThan(SIZE * SIZE);
    // Each error a few times. Once for each kind of column, it is 1,000 for each row and kind.
    expect(joined).toBeLessThan(200 * SIZE * SIZE);
  });

  /** @scenario "A small save cannot hold up the server" */
  it("counts a few values for each row and kind when each row has an evaluator of its own", () => {
    const displaced = Array.from({ length: SIZE }, (_none, row) =>
      rowWith({ verdicts: new Map([[`check-${row}`, 1]]) }),
    );
    const { isAmbiguous, counted } = lookedUpIn(displaced);

    expect(isAmbiguous).toBe(false);
    expect(counted).toBeGreaterThan(5 * SIZE * SIZE);
  });

  /** @scenario "A small save cannot hold up the server" */
  it("counts the characters of what it joins", () => {
    const evaluators = new Set(["n".repeat(10_000)]);

    expect(texts.judgesWithin({ panel: evaluators, evaluators }).read).toBeGreaterThan(100);
  });

  /** @scenario "A small save cannot hold up the server" */
  it.each([
    { rows: 3, narrowed: 3 * 3 },
    // More than a few are grouped, and those that a copy may word itself are read again.
    { rows: 10, narrowed: 3 * 10 + 10 },
  ])("counts all that it reads of $rows stored rows towards the limit", ({ rows, narrowed }) => {
    const stored = Array.from({ length: rows }, (_none, row) => judgedFailed(row));
    const sent = rowWith({ verdicts: new Map([["check", { status: "error", details: "Slow" }]]) });
    let counted = 0;
    const count = (values: number): void => {
      counted += values;
    };
    const lookUp = completeRowLookup({ stored, count, texts });

    const likely = lookUp({ isVerdict: false, evaluators: sent.evaluators })(sent)?.findLikely();

    expect(likely).toHaveLength(rows);
    // The evaluators, the one group that they judged, each row's text, and three things said.
    expect(counted).toBe(7 + 1 + 6 * rows + narrowed);
  });

  it.each([
    { heldIn: "metadata", rowOf: failed },
    { heldIn: "a verdict", rowOf: judgedFailed },
    {
      heldIn: "the row itself",
      rowOf: (row: number): ResultRow => ({ ...rowWith({}), error: `Failed ${row}` }),
    },
  ])("tells rows apart by the end of an error in $heldIn", ({ rowOf }) => {
    expect(texts.textOf(rowOf(1))).toBe(texts.textOf(rowOf(1)));
    expect(texts.textOf(rowOf(1))).not.toBe(texts.textOf(rowOf(2)));
  });
});

describe("given a row without its cost beside the same one without any metadata", () => {
  const savedAs = ({ outputs, metadata }: { outputs: string[]; metadata: Cell["metadata"][] }) =>
    boardWith({
      ...EMPTY,
      runId: "run-1",
      targetOutputs: { "column-0": outputs },
      targetMetadata: { "column-0": metadata },
    });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses it at another place", () => {
    const cost = 0.1;
    const stored = savedAs({ outputs: ["Yes", "Yes", "No"], metadata: [{ cost }, { cost }, {}] });
    const sent = savedAs({ outputs: ["No", "Yes", "Yes"], metadata: [{}, null, {}] });

    expect(acceptedBoard({ sent, stored })).toEqual(REFUSED);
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
