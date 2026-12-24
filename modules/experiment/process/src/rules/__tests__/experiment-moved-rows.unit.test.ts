/** Incomplete results that a save holds at another place than the stored ones. */
import type { PersistedResults } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import {
  asStored,
  boardWith,
  COST,
  EMPTY,
  FIRST,
  NEW,
  PLACEHOLDER,
  REFUSED,
  resultsOf,
  type Row,
  savedOver,
  SECOND,
} from "./experiment-board-acceptance.fixture.ts";

const SECOND_COSTLESS: Row = { ...SECOND, metadata: { duration: 80, traceId: "trace-2" } };

type Numbered = (row: number) => Row;
type Copies = { name: string; whole: Numbered; cut: Numbered };

const judged = (row: number, lacking: Record<string, unknown> = {}): Row => ({
  output: `Answer ${row}`,
  verdict: { status: "processed", score: row, details: `About ${row}`, ...lacking },
});
const lackingInVerdict = [
  "cost",
  "total_cost",
  "response_cost",
  "usage",
  "_hidden_params",
  "raw_response",
  "reason",
].map((field) => ({
  name: `a verdict without its ${field}`,
  whole: (row: number) => judged(row, { [field]: { amount: row } }),
  cut: (row: number) => judged(row),
}));

const COPIES: Copies[] = [
  {
    name: "an output without its text",
    whole: (row) => ({ output: `Answer ${row}`, verdict: { status: "processed", score: row } }),
    cut: (row) => ({ output: PLACEHOLDER, verdict: { status: "processed", score: row } }),
  },
  {
    name: "an output with one text left out",
    whole: (row) => ({ output: { reply: `Answer ${row}`, score: row } }),
    cut: (row) => ({ output: { reply: PLACEHOLDER, score: row } }),
  },
  {
    name: "a nested output",
    whole: (row) => ({ output: { a: { b: `Answer ${row}` }, score: row } }),
    cut: (row) => ({ output: { a: { b: PLACEHOLDER }, score: row } }),
  },
  {
    name: "a list of messages",
    whole: (row) => ({ output: [{ role: "assistant", id: row, content: `Answer ${row}` }] }),
    cut: (row) => ({ output: [{ role: "assistant", id: row, content: PLACEHOLDER }] }),
  },
  {
    name: "a row without its cost",
    whole: (row) => ({ output: `Answer ${row}`, metadata: { cost: row, duration: row } }),
    cut: (row) => ({ output: `Answer ${row}`, metadata: { duration: row } }),
  },
  ...lackingInVerdict,
];
const IDENTITIES = [
  { rows: "with trace ids", idOf: (row: number) => ({ traceId: `trace-${row}` }) },
  { rows: "without trace ids", idOf: () => ({}) },
];

/** The results of the "agent" column under another name. */
const renamed = (results: PersistedResults): PersistedResults => {
  const rename = <Cells>({ agent }: Record<string, Cells>): Record<string, Cells> =>
    agent === undefined ? {} : { late: agent };
  return {
    ...results,
    targetOutputs: rename(results.targetOutputs),
    targetMetadata: rename(results.targetMetadata),
    errors: rename(results.errors),
    evaluatorResults: rename(results.evaluatorResults),
  };
};

describe.each(IDENTITIES)("given stored rows $rows", ({ idOf }) => {
  const placed = ({ rowOf, order }: { rowOf: Numbered; order: number[] }): Row[] =>
    order.map((row) => {
      const cells = rowOf(row);
      return { ...cells, metadata: { ...cells.metadata, ...idOf(row) } };
    });

  describe.each(COPIES)("when a save holds $name", ({ whole, cut }) => {
    const stored = placed({ rowOf: whole, order: [1, 2] });

    /** @scenario "An incomplete row that is stored at another place refuses the save" */
    it.each([
      { change: "deleted", order: [2] },
      { change: "reordered", order: [2, 1] },
    ])("refuses it when rows were $change", ({ order }) => {
      expect(savedOver({ stored, sent: placed({ rowOf: cut, order }) })).toEqual(REFUSED);
    });

    /** @scenario "Complete results that move are saved as sent" */
    it("saves the complete rows when they are reordered", () => {
      const sent = placed({ rowOf: whole, order: [2, 1] });

      expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
    });

    /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
    it("keeps the stored rows when none moved", () => {
      const sent = placed({ rowOf: cut, order: [1, 2] });

      expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(stored));
    });

    /** @scenario "An incomplete column that is stored under another name refuses the save" */
    it.each([
      { old: "gone", left: {} },
      { old: "left empty", left: { agent: [null, null] } },
    ])("refuses it under another column name, the old one $old", ({ left }) => {
      const results = renamed(resultsOf(placed({ rowOf: cut, order: [1, 2] })));
      const sent = { ...results, targetOutputs: { ...left, ...results.targetOutputs } };

      const answer = acceptedBoard({
        sent: boardWith(sent),
        stored: boardWith(resultsOf(stored)),
      });

      expect(answer).toEqual(REFUSED);
    });

    /** @scenario "Complete results that move are saved as sent" */
    it("saves the complete column under another name", () => {
      const sent = renamed(resultsOf(stored));

      const answer = acceptedBoard({
        sent: boardWith(sent),
        stored: boardWith(resultsOf(stored)),
      });

      expect(asStored(answer)).toEqual(sent);
    });
  });
});

describe("given an evaluator column whose verdicts moved", () => {
  const judge = (verdicts: Record<string, unknown>[]): PersistedResults => ({
    ...EMPTY,
    runId: "run-1",
    targetOutputs: { judge: verdicts },
    targetMetadata: { judge: verdicts.map(({ score }) => ({ traceId: `trace-${String(score)}` })) },
  });
  const verdictOf = (score: number) => ({ status: "processed", score, details: `About ${score}` });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses the save when they lack their cost", () => {
    const stored = judge([1, 2].map((score) => ({ ...verdictOf(score), cost: COST })));
    const sent = judge([2, 1].map(verdictOf));

    expect(acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) })).toEqual(REFUSED);
  });
});

describe("given a row without its cost", () => {
  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it.each([
    { name: "deleted", sent: [SECOND_COSTLESS] },
    { name: "reordered", sent: [SECOND_COSTLESS, FIRST] },
  ])("refuses the save when rows were $name", ({ sent }) => {
    expect(savedOver({ stored: [FIRST, SECOND], sent })).toEqual(REFUSED);
  });

  /** @scenario "A new result without a cost is saved as sent" */
  it("saves a new result and keeps the cost of the row beside it", () => {
    const result = savedOver({ stored: [FIRST, SECOND], sent: [NEW, SECOND_COSTLESS] });

    expect(asStored(result)).toEqual(resultsOf([NEW, SECOND]));
  });
});

describe("given complete rows without trace ids that differ in their cost only", () => {
  const answered: Row = { output: "Yes", verdict: { status: "processed", passed: true } };
  const costly: Row = { ...answered, verdict: { ...answered.verdict, cost: COST } };

  /** @scenario "Complete results that move are saved as sent" */
  it("saves them as sent when they are reordered", () => {
    const sent = [costly, { output: "No" }, answered];

    const result = savedOver({ stored: [answered, costly, { output: "No" }], sent });

    expect(asStored(result)).toEqual(resultsOf(sent));
  });
});

describe("given placeholder rows without metadata", () => {
  const stored: Row[] = [{ output: "One" }, { output: "Two" }, {}];
  const copied: Row = { output: PLACEHOLDER };

  /** @scenario "A placeholder that could be one of several rows refuses the save" */
  it.each([
    { name: "another row was emptied", sent: [copied, {}, {}] },
    { name: "another row is no longer there", sent: [copied] },
    { name: "another row changed", sent: [{ output: "New" }, copied, {}] },
    { name: "another row is gone and an empty one filled", sent: [{ output: "One" }, {}, copied] },
  ])("refuses the save when $name", ({ sent }) => {
    expect(savedOver({ stored, sent })).toEqual(REFUSED);
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it.each([
    { name: "the rows are unchanged", sent: [copied, copied, {}], kept: stored },
    {
      name: "an empty row was filled",
      sent: [copied, copied, NEW],
      kept: [{ output: "One" }, { output: "Two" }, NEW],
    },
  ])("keeps the stored rows when $name", ({ sent, kept }) => {
    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(kept));
  });

  /** @scenario "A placeholder that could be one of several rows refuses the save" */
  it("refuses the save when the column is stored under another name", () => {
    const held = boardWith(resultsOf(stored));
    const sent = { ...EMPTY, runId: "run-1", targetOutputs: { late: [PLACEHOLDER] } };

    expect(acceptedBoard({ sent: boardWith(sent), stored: held })).toEqual(REFUSED);
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps the stored row when every row it could be says the same", () => {
    const alike: Row[] = [{ output: "Yes" }, { output: "Yes" }];

    const result = savedOver({ stored: alike, sent: [copied, {}] });

    expect(asStored(result)).toEqual(resultsOf([{ output: "Yes" }, {}]));
  });
});

describe("given a large column whose rows are alike and carry nothing that identifies them", () => {
  const verdict = { status: "processed", passed: true, details: "Matches" };
  const answered: Row = { output: "Yes", verdict };
  const copied: Row = { output: PLACEHOLDER, verdict: { ...verdict, details: PLACEHOLDER } };
  const everyOther = (row: Row): Row[] =>
    Array.from({ length: 1000 }, (_none, index) => (index % 2 === 0 ? row : {}));
  const alike = Array.from({ length: 1000 }, () => answered);

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps the stored rows when half of them are cleared", () => {
    const result = savedOver({ stored: alike, sent: everyOther(copied) });

    expect(asStored(result)).toEqual(resultsOf(everyOther(answered)));
  });

  /** @scenario "A placeholder that could be one of several rows refuses the save" */
  it("refuses the save when one of the cleared rows differs", () => {
    const stored = [...alike.slice(0, -1), { ...answered, output: "No" }];

    expect(savedOver({ stored, sent: everyOther(copied) })).toEqual(REFUSED);
  });
});

describe("given a large board of distinct rows without metadata, half of them run again", () => {
  const ROWS = 1000;
  const columns = Array.from({ length: 20 }, (_none, at) => `column-${at}`);
  const everyColumn = (rowOf: Numbered): PersistedResults => {
    const rows = Array.from({ length: ROWS }, (_none, row) => rowOf(row));
    const outputs = rows.map(({ output }) => output);
    const exact = rows.map(({ verdict }) => verdict);
    return {
      ...EMPTY,
      targetOutputs: Object.fromEntries(columns.map((id) => [id, outputs])),
      evaluatorResults: Object.fromEntries(columns.map((id) => [id, { exact }])),
    };
  };
  const verdictOf = (score: number) => ({ status: "processed", score, details: "Close" });

  /** @scenario "A large board is settled without comparing every row with every other" */
  it.each<{ copy: string; scoreOf: (row: number) => number; cut: Numbered }>([
    {
      copy: "without texts",
      scoreOf: (row) => row,
      cut: (row) => ({
        output: { reply: PLACEHOLDER },
        verdict: { ...verdictOf(row), details: PLACEHOLDER },
      }),
    },
    {
      copy: "without costs",
      scoreOf: () => 1,
      cut: (row) => ({ output: { reply: `Answer ${row}` }, verdict: verdictOf(1) }),
    },
  ])("reads each stored output a few times when the rest is a copy $copy", ({ scoreOf, cut }) => {
    let reads = 0;
    const counted = (text: string): object =>
      Object.defineProperty({}, "reply", {
        enumerable: true,
        get: () => {
          reads += 1;
          return text;
        },
      });
    const stored = everyColumn((row) => ({
      output: counted(`Answer ${row}`),
      verdict: { ...verdictOf(scoreOf(row)), cost: COST },
    }));
    const sent = everyColumn((row) =>
      row % 2 === 0
        ? { output: { reply: `New ${row}` }, verdict: verdictOf(scoreOf(row)) }
        : cut(row),
    );

    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });

    expect(answer.kind).toBe("accepted");
    expect(reads / (ROWS * columns.length)).toBeLessThan(20);
  });
});
