/** Saves whose rows were deleted, inserted or reordered since the results were read. */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
  type TargetRowMetadata,
} from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";

const PLACEHOLDER = "[REDACTED]";
const FAILURE = {
  code: "agent_unreachable",
  kind: "agent_unreachable",
  retryable: true,
  meta: {},
  httpStatus: 502,
  fault: "customer" as const,
  reasons: [],
};

/** One row of a column, as a run leaves it. */
type Row = {
  output?: unknown;
  metadata?: TargetRowMetadata;
  error?: string;
  verdict?: Record<string, unknown>;
};
type Columns = Record<string, Row[]>;

const FIRST: Row = {
  output: "Forty two",
  metadata: { cost: 0.02, duration: 120, traceId: "trace-1" },
  verdict: { status: "processed", score: 0.2, details: "Too low", cost: 0.001 },
};
const SECOND: Row = {
  output: { reply: "Thirteen" },
  metadata: { cost: 0.05, duration: 120, traceId: "trace-2" },
  verdict: { status: "processed", score: 0.2, details: "Too high", cost: 0.002 },
};
const FAILED: Row = { metadata: { duration: 9, traceId: "trace-3", domainError: FAILURE } };
const NEW: Row = { output: "New", metadata: { duration: 3, traceId: "trace-9" } };

const FIRST_TEXTLESS: Row = {
  ...FIRST,
  output: PLACEHOLDER,
  verdict: { status: "processed", score: 0.2, details: PLACEHOLDER, cost: 0.001 },
};
const SECOND_TEXTLESS: Row = {
  ...SECOND,
  output: { reply: PLACEHOLDER },
  verdict: { status: "processed", score: 0.2, details: PLACEHOLDER, cost: 0.002 },
};
const FAILED_TEXTLESS: Row = {
  error: PLACEHOLDER,
  metadata: { duration: 9, traceId: "trace-3" },
};

const withoutCost = ({ metadata, verdict, ...row }: Row): Row => {
  const { cost: _cost, ...rest } = metadata ?? {};
  return {
    ...row,
    metadata: rest,
    ...(verdict ? { verdict: { ...verdict, cost: null } } : {}),
  };
};

const listsOf = <Value>(columns: Columns, pick: (row: Row) => Value) =>
  Object.fromEntries(
    Object.entries(columns).map(([id, rows]) => [id, rows.map((row) => pick(row) ?? null)]),
  );

const boardOf = (columns: Columns): PersistedEvaluationsV3State => ({
  name: "Support",
  activeDatasetId: "inline-1",
  datasets: [],
  evaluators: [],
  targets: Object.keys(columns).map((id) => ({
    id,
    type: "prompt",
    inputs: [],
    outputs: [],
    mappings: {},
  })),
  results: persistedResultsSchema.parse({
    targetOutputs: listsOf(columns, ({ output }) => output),
    targetMetadata: listsOf(columns, ({ metadata }) => metadata),
    errors: listsOf(columns, ({ error }) => error),
    evaluatorResults: Object.fromEntries(
      Object.entries(columns).map(([id, rows]) => [
        id,
        { judge: rows.map(({ verdict }) => verdict ?? null) },
      ]),
    ),
  }),
});

/** The results as JSON holds them, or null when the save is refused. */
const savedOver = (stored: Columns, sent: Columns): PersistedResults | null => {
  const board = acceptedBoard({ sent: boardOf(sent), stored: boardOf(stored) });
  return board && persistedResultsSchema.parse(JSON.parse(JSON.stringify(board.results)));
};
const resultsOf = (columns: Columns) => boardOf(columns).results;
const texts = (...outputs: unknown[]): Row[] => outputs.map((output) => ({ output }));

const STORED = [FIRST, SECOND, FAILED];
const MOVES = [
  { move: "deleted", order: [1, 2] },
  { move: "reordered", order: [2, 0, 1] },
  { move: "inserted", order: [3, 0, 1, 2] },
];
const COPIES = [
  { without: "costs", copies: [...STORED, NEW].map(withoutCost) },
  { without: "texts", copies: [FIRST_TEXTLESS, SECOND_TEXTLESS, FAILED_TEXTLESS, NEW] },
  {
    without: "both",
    copies: [FIRST_TEXTLESS, SECOND_TEXTLESS, FAILED_TEXTLESS, NEW].map(withoutCost),
  },
];

describe.each(MOVES)("given rows were $move since the results were read", ({ order }) => {
  const inOrder = (rows: Row[]): Row[] => order.flatMap((from) => rows[from] ?? []);

  /** @scenario "Incomplete rows that moved keep their own stored results" */
  it.each(COPIES)("keeps each row's own results when they are without $without", ({ copies }) => {
    expect(savedOver({ agent: STORED }, { agent: inOrder(copies) })).toEqual(
      resultsOf({ agent: inOrder([...STORED, NEW]) }),
    );
  });
});

describe("given a placeholder in a row that moved", () => {
  /** @scenario "A placeholder that cannot be placed refuses the save" */
  it("refuses it when several stored rows could be the one", () => {
    const stored = { agent: texts("One", "Two", "Three") };

    expect(savedOver(stored, { agent: texts(PLACEHOLDER, PLACEHOLDER) })).toBeNull();
  });

  /** @scenario "A placeholder that cannot be placed refuses the save" */
  it("refuses it when only another column shows that rows moved", () => {
    const stored = { agent: [FIRST, SECOND], other: texts("One", "Two") };
    const sent = {
      agent: [SECOND_TEXTLESS, FIRST_TEXTLESS],
      other: texts(PLACEHOLDER, PLACEHOLDER),
    };

    expect(savedOver(stored, sent)).toBeNull();
  });

  /** @scenario "A placeholder that cannot be placed refuses the save" */
  it("refuses it when it could also be the row at its place with another verdict", () => {
    const passed = { status: "processed", passed: true };
    const failed = { status: "processed", passed: false };
    const stored = {
      agent: [
        { output: "One", verdict: passed },
        { output: "Two", verdict: failed },
      ],
    };
    const sent = {
      agent: [
        { output: PLACEHOLDER, verdict: failed },
        { output: PLACEHOLDER, verdict: failed },
      ],
    };

    expect(savedOver(stored, sent)).toBeNull();
  });

  /** @scenario "Incomplete rows that moved keep their own stored results" */
  it("keeps the result when every stored row it could be holds the same", () => {
    expect(savedOver({ agent: texts("Yes", "Yes") }, { agent: texts(PLACEHOLDER) })).toEqual(
      resultsOf({ agent: texts("Yes") }),
    );
  });
});

describe("given a stored output that reads as a placeholder", () => {
  const recorded: Row = { output: PLACEHOLDER, metadata: { cost: 0.01, traceId: "trace-4" } };

  /** @scenario "An output that reads as a placeholder is kept when rows move" */
  it.each([
    { name: "alone", sent: [recorded] },
    { name: "beside other rows", sent: [recorded, SECOND] },
    { name: "in another order", sent: [SECOND, FIRST, recorded] },
  ])("saves it $name", ({ sent }) => {
    expect(savedOver({ agent: [FIRST, recorded, SECOND] }, { agent: sent })).toEqual(
      resultsOf({ agent: sent }),
    );
  });

  /** @scenario "An output that reads as a placeholder is kept when rows move" */
  it.each([
    { name: "a row before it is deleted", sent: texts(PLACEHOLDER, "Three") },
    { name: "rows are reordered", sent: texts("Three", "One", PLACEHOLDER) },
  ])("saves it without metadata when $name and other texts are there", ({ sent }) => {
    const stored = { agent: texts("One", PLACEHOLDER, "Three") };

    expect(savedOver(stored, { agent: sent })).toEqual(resultsOf({ agent: sent }));
  });

  /** @scenario "A placeholder that cannot be placed refuses the save" */
  it("refuses it when nothing tells it from an incomplete copy", () => {
    const stored = { agent: texts("One", PLACEHOLDER) };

    expect(savedOver(stored, { agent: texts(PLACEHOLDER) })).toBeNull();
  });
});

describe("given a cell without its cost in a row that moved", () => {
  const answer = (cost?: number): Row => ({
    output: "Yes",
    metadata: { duration: 5, ...(cost === undefined ? {} : { cost }) },
  });

  /** @scenario "A cell without a cost that matches no one stored row is saved as sent" */
  it("saves it as sent when stored rows differ only by cost", () => {
    const sent = { agent: [answer(), answer()] };

    expect(savedOver({ agent: [FIRST, answer(0.1), answer(0.2)] }, sent)).toEqual(resultsOf(sent));
  });

  /** @scenario "A cell without a cost that matches no one stored row is saved as sent" */
  it("saves a new cell that has none", () => {
    const sent = { agent: [NEW, SECOND, withoutCost(FIRST)] };

    expect(savedOver({ agent: [FIRST, SECOND] }, sent)).toEqual(
      resultsOf({ agent: [NEW, SECOND, FIRST] }),
    );
  });
});
