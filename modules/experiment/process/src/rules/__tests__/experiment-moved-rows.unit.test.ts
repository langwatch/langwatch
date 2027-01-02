/** Incomplete results that a save holds at another place than the stored ones. */
import type { PersistedResults, TargetRowMetadata } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import {
  asStored,
  boardWith,
  COST,
  EMPTY,
  FAILURE,
  FIRST,
  NEW,
  PLACEHOLDER,
  REFUSED,
  resultsOf,
  type Row,
  savedOver,
  SECOND,
  timed,
} from "./experiment-board-acceptance.fixture.ts";

const SECOND_COSTLESS: Row = { ...SECOND, metadata: { duration: 80, traceId: "trace-2" } };

type Numbered = (row: number) => Row;
type Copies = { name: string; whole: Numbered; cut: Numbered };
type Leftover = { old: string; left: Record<string, unknown[]> };
type HalfRunAgain = { copy: string; scoreOf: (row: number) => number; cut: Numbered };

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
    it.each<Leftover>([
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

describe.each(IDENTITIES)("given two stored columns with results $rows", ({ idOf }) => {
  const inColumns = (columns: Record<string, Row[]>): PersistedResults => {
    const each = <Cell>(pick: (row: Row) => Cell | undefined): Record<string, (Cell | null)[]> =>
      Object.fromEntries(
        Object.entries(columns).map(([id, rows]) => [id, rows.map((row) => pick(row) ?? null)]),
      );
    return {
      runId: "run-1",
      targetOutputs: each(({ output }) => output),
      targetMetadata: each(({ metadata }) => metadata),
      errors: each(({ error }) => error),
      evaluatorResults: {},
    };
  };
  const cut: Numbered = (row) => ({
    output: `Answer ${row}`,
    metadata: { duration: row, ...idOf(row) },
  });
  const whole: Numbered = (row) => ({
    output: `Answer ${row}`,
    metadata: { duration: row, cost: row, ...idOf(row) },
  });
  const stored = inColumns({ agent: [whole(1)], other: [whole(2)] });
  const CHANGES = [
    { change: "renamed over the other", columnsOf: (of: Numbered) => ({ other: [of(1)] }) },
    { change: "swapped", columnsOf: (of: Numbered) => ({ agent: [of(2)], other: [of(1)] }) },
  ];

  /** @scenario "An incomplete column that is stored under another name refuses the save" */
  it.each(CHANGES)("refuses rows without their cost when one is $change", ({ columnsOf }) => {
    const sent = boardWith(inColumns(columnsOf(cut)));

    expect(acceptedBoard({ sent, stored: boardWith(stored) })).toEqual(REFUSED);
  });

  /** @scenario "Complete results that move are saved as sent" */
  it.each(CHANGES)("saves complete rows when one is $change", ({ columnsOf }) => {
    const sent = inColumns(columnsOf(whole));

    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });

    expect(asStored(answer)).toEqual(sent);
  });
});

describe("given rows with trace ids whose own text reads as a placeholder", () => {
  const literal: Row = { output: PLACEHOLDER, metadata: { duration: 4, traceId: "trace-3" } };
  const nested: Row = {
    output: { reply: PLACEHOLDER, score: 1 },
    metadata: { duration: 5, traceId: "trace-4" },
  };
  const stored = [literal, SECOND, nested];

  /** @scenario "Complete results that move are saved as sent" */
  it.each([
    { change: "reordered", sent: [nested, literal, SECOND] },
    { change: "deleted", sent: [SECOND, nested] },
    { change: "cleared", sent: [literal, {}, nested] },
  ])("saves the complete rows when some are $change", ({ sent }) => {
    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
  });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses a row without its text at the place of one that reads the same", () => {
    const sent = [{ ...SECOND, output: PLACEHOLDER }, literal, nested];

    expect(savedOver({ stored, sent })).toEqual(REFUSED);
  });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses a moved row that lacks a text beside a value that changed", () => {
    const metadata = { cost: 0.01, duration: 6, traceId: "trace-5" };
    const paris: Row = { output: { reply: "Paris", score: 1 }, metadata };
    const cut: Row = { output: { reply: PLACEHOLDER, score: 2 }, metadata };

    expect(savedOver({ stored: [FIRST, paris], sent: [cut, FIRST] })).toEqual(REFUSED);
  });
});

describe("given a placeholder without a trace in a new row of the stored run", () => {
  /** @scenario "A placeholder that may stand for another result refuses the save" */
  it("refuses the save when a stored trace is held nowhere", () => {
    const sent = [NEW, { output: PLACEHOLDER, metadata: {} }];

    expect(savedOver({ stored: [FIRST], sent })).toEqual(REFUSED);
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

describe("given an evaluator column beside an empty prompt column", () => {
  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses a moved verdict without its explanation", () => {
    const inJudge = (verdicts: Record<string, unknown>[]) =>
      boardWith({ ...EMPTY, runId: "run-1", targetOutputs: { agent: [null], judge: verdicts } });
    const [first, second] = [1, 2].map((score) => ({ status: "processed", score }));
    const stored = inJudge([{ ...first }, { ...second, reason: "Slow" }]);

    expect(acceptedBoard({ sent: inJudge([{ ...second }]), stored })).toEqual(REFUSED);
  });
});

describe("given a cell without a trace id that failed with a coded error", () => {
  const failedWith = (said: string): Row => ({
    error: "Refused",
    metadata: { domainError: { ...FAILURE, meta: { said } } },
  });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses it at another place without a text of that error", () => {
    const stored = [FIRST, failedWith("Too long")];

    expect(savedOver({ stored, sent: [failedWith(PLACEHOLDER)] })).toEqual(REFUSED);
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves it at another place when that text is stored as a placeholder", () => {
    const sent = [failedWith(PLACEHOLDER), FIRST];

    expect(asStored(savedOver({ stored: sent.toReversed(), sent }))).toEqual(resultsOf(sent));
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

  /** @scenario "Complete results that move are saved as sent" */
  it("saves a row still at its place when the one with a cost is cleared", () => {
    const sent = [answered, {}];

    expect(asStored(savedOver({ stored: [answered, costly], sent }))).toEqual(resultsOf(sent));
  });
});

describe("given rows without trace ids whose verdicts look like copies of each other", () => {
  const passed = { status: "processed", passed: true, score: 1 };
  const failed = { status: "error", domainError: FAILURE };
  type Verdicts = { name: string; paris: Row["verdict"]; rome: Row["verdict"] };

  /** @scenario "Complete results that move are saved as sent" */
  it.each<Verdicts>([
    { name: "one of them with a cost", paris: { ...passed, cost: COST }, rome: passed },
    {
      name: "both failed with one code",
      paris: { ...failed, details: "Timed out" },
      rome: { ...failed, details: "Refused" },
    },
  ])("saves each verdict with its own row when they swap, $name", ({ paris, rome }) => {
    const stored: Row[] = [
      { output: "Paris", verdict: paris },
      { output: "Rome", verdict: rome },
    ];
    const sent = stored.toReversed();

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps a verdict's cost when only the error beside its output changes", () => {
    const costly: Row = { output: "Paris", verdict: { ...passed, cost: COST } };
    const sent: Row[] = [{ output: "Paris", error: "Edited", verdict: passed }];

    const result = savedOver({ stored: [costly], sent });

    expect(asStored(result)).toEqual(resultsOf([{ ...costly, error: "Edited" }]));
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps a verdict's cost when only the output beside it is cleared", () => {
    const costly = { ...passed, cost: COST };

    const result = savedOver({
      stored: [{ output: "Paris", verdict: costly }],
      sent: [{ verdict: passed }],
    });

    expect(asStored(result)).toEqual(resultsOf([{ verdict: costly }]));
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves a verdict without an output as sent when it swaps with a row that has a cost", () => {
    const stored: Row[] = [
      { output: "Paris", verdict: { ...passed, cost: COST } },
      { verdict: passed },
    ];
    const sent = stored.toReversed();

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
  });
});

describe("given complete rows without trace ids and an evaluator the save changes", () => {
  const judgedRow = (row: number): Row => ({
    output: row % 2 === 0 ? "Yes" : "No",
    verdict: { status: "processed", passed: true, details: `About ${row}` },
  });

  /** @scenario "A complete row is saved however many stored rows look like it" */
  it.each([45, 1000])("saves %i rows of few different outputs with it cleared", (length) => {
    const stored = Array.from({ length }, (_none, row) => judgedRow(row));
    const sent = stored.map(({ output }) => ({ output }));

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves reordered rows with it removed", () => {
    const stored = [judgedRow(0), judgedRow(1)];
    const sent = { ...resultsOf([{ output: "No" }, { output: "Yes" }]), evaluatorResults: {} };

    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(resultsOf(stored)) });

    expect(asStored(answer)).toEqual(sent);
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

  /** @scenario "A placeholder that could be one of several rows refuses the save" */
  it.each<{ gone: string; costs: TargetRowMetadata[] }>([
    { gone: "without a cost", costs: [{ cost: 0.02 }, {}] },
    { gone: "with a cost", costs: [{}, { cost: 0.02 }] },
  ])("refuses the save when a row $gone is gone that is otherwise the same", ({ costs }) => {
    const held = costs.map((metadata): Row => ({ output: "Yes", metadata }));

    expect(savedOver({ stored: held, sent: [{ ...copied, metadata: {} }] })).toEqual(REFUSED);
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

/** Outputs that count how often their text is read. */
const countedReplies = () => {
  let count = 0;
  const counted = (text: string): object =>
    Object.defineProperty({}, "reply", {
      enumerable: true,
      get: () => {
        count += 1;
        return text;
      },
    });
  return { counted, reads: () => count };
};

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
  /** The same verdicts, each column's by an evaluator of its own. */
  const judgedApart = (results: PersistedResults): PersistedResults => ({
    ...results,
    evaluatorResults: Object.fromEntries(
      Object.entries(results.evaluatorResults).map(([id, { exact = [] }]) => [
        id,
        { [`exact-${id}`]: exact },
      ]),
    ),
  });

  /** @scenario "A large board is settled without comparing every row with every other" */
  it.each<HalfRunAgain>([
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
    const { counted, reads } = countedReplies();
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
    expect(reads() / (ROWS * columns.length)).toBeLessThan(20);
  });

  /** @scenario "A large board is settled without comparing every row with every other" */
  it("reads each stored output a few times when each column has its own evaluator", () => {
    const { counted, reads } = countedReplies();
    const stored = everyColumn((row) => ({
      output: counted(`Answer ${row}`),
      verdict: { ...verdictOf(row), cost: COST },
    }));
    const sent = everyColumn((row) => ({
      output: { reply: row % 2 === 0 ? `New ${row}` : PLACEHOLDER },
      verdict: verdictOf(row),
    }));

    const answer = acceptedBoard({
      sent: boardWith(judgedApart(sent)),
      stored: boardWith(judgedApart(stored)),
    });

    expect(answer.kind).toBe("accepted");
    // About 7 with one lookup for the save, and 15 with one for each column.
    expect(reads() / (ROWS * columns.length)).toBeLessThan(10);
  });

  /** @scenario "A large board is settled without comparing every row with every other" */
  it("reads each stored output a few times when only a value inside it tells rows apart", () => {
    const { counted, reads } = countedReplies();
    const stored = everyColumn((row) => ({
      output: [{ id: row, said: counted(`Answer ${row}`) }],
    }));
    const sent = everyColumn((row) => ({
      output: [{ id: row, said: { reply: row % 2 === 0 ? `New ${row}` : PLACEHOLDER } }],
    }));

    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });

    expect(answer.kind).toBe("accepted");
    expect(reads() / (ROWS * columns.length)).toBeLessThan(20);
  });
});

describe("given a large column whose rows share each of their values with many others", () => {
  const SIDE = 50;
  const rowsOf = (replyOf: (cell: { isChanged: boolean; row: number }) => string): Row[] =>
    Array.from({ length: SIDE * SIDE }, (_none, row) => {
      const [across, down] = [row % SIDE, Math.floor(row / SIDE)];
      const reply = replyOf({ isChanged: (across + down) % 2 === 0, row });
      return { output: { across, down, reply } };
    });
  const stored = rowsOf(({ row }) => `Answer ${row}`);

  /** @scenario "An incomplete row that many stored rows look like refuses the save" */
  it("refuses incomplete rows beside many changed ones", () => {
    const sent = rowsOf(({ isChanged, row }) => (isChanged ? `New ${row}` : PLACEHOLDER));

    expect(savedOver({ stored, sent })).toEqual(REFUSED);
  });

  /** @scenario "A cell that differs is saved as sent" */
  it("saves complete rows beside many changed ones", () => {
    const sent = rowsOf(({ isChanged, row }) => (isChanged ? `New ${row}` : `Answer ${row}`));

    expect(asStored(savedOver({ stored, sent }))).toEqual(resultsOf(sent));
  });
});

describe("given large columns whose incomplete rows each look like 20 changed ones", () => {
  const SIDE = 40;
  type Place = { across: number; down: number };
  const inColumns = ({
    count,
    outputOf,
  }: {
    count: number;
    outputOf: (place: Place) => unknown;
  }): PersistedResults => {
    const outputs = Array.from({ length: SIDE * SIDE }, (_none, row) =>
      outputOf({ across: row % SIDE, down: Math.floor(row / SIDE) }),
    );
    const columns = Array.from({ length: count }, (_none, at) => [`column-${at}`, outputs]);
    return { ...EMPTY, targetOutputs: Object.fromEntries(columns) };
  };
  const savedColumns = (count: number) => {
    const { counted, reads } = countedReplies();
    const stored = inColumns({
      count,
      outputOf: ({ across, down }) => ({ across, down: counted(`Down ${down}`), said: "Yes" }),
    });
    const sent = inColumns({
      count,
      outputOf: ({ across, down }) => ({
        across,
        down: { reply: `Down ${down}` },
        said: (across + down) % 2 === 0 ? "New" : PLACEHOLDER,
      }),
    });
    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });
    return { answer, readsPerOutput: reads() / (SIDE * SIDE * count) };
  };

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("saves one such column", () => {
    expect(savedColumns(1).answer.kind).toBe("accepted");
  });

  /** @scenario "A save that needs too many comparisons is refused" */
  it("refuses twenty of them before comparing them all", () => {
    const { answer, readsPerOutput } = savedColumns(20);

    expect(answer).toEqual(REFUSED);
    // About 6 with the limit for the whole save, and 25 without it.
    expect(readsPerOutput).toBeLessThan(10);
  });
});

describe("given a name of 17,000 characters over many values", () => {
  const LONG = "n".repeat(17_000);
  const numbers = Array.from({ length: 5000 }, (_none, at) => at);

  /** @scenario "A small save cannot hold up the server" */
  it("settles a moved result with such a field in little time", () => {
    const rowOf = (reply: string): Row => ({ output: { [LONG]: numbers, reply } });

    const { answer, seconds } = timed(() =>
      savedOver({ stored: [rowOf("One"), {}], sent: [{}, rowOf(PLACEHOLDER)] }),
    );

    expect(answer).toEqual(REFUSED);
    expect(seconds).toBeLessThan(5);
  });

  /** @scenario "A small save cannot hold up the server" */
  it("settles the moved verdicts of such an evaluator in little time", () => {
    const judgedBy = (verdicts: unknown[]) =>
      boardWith({ ...EMPTY, runId: "run-1", evaluatorResults: { agent: { [LONG]: verdicts } } });
    const stored = judgedBy(numbers.map((score) => ({ score, cost: COST })));
    const sent = judgedBy(numbers.map((score) => ({ score })).toReversed());

    const { answer, seconds } = timed(() => acceptedBoard({ sent, stored }));

    expect(answer).toEqual(REFUSED);
    expect(seconds).toBeLessThan(5);
  });
});

describe("given a save that compares large stored rows again and again", () => {
  /** @scenario "A save that needs too many comparisons is refused" */
  it("refuses many rows that name the trace of one large row", () => {
    const large = Array.from({ length: 20_000 }, (_none, at) => at);
    const metadata = { traceId: "trace-1" };
    const naming = (length: number): Row[] =>
      Array.from({ length }, (_none, row) => ({ output: [row, "New"], metadata }));
    const stored = [{ output: large, metadata }];

    expect(savedOver({ stored, sent: naming(100) }).kind).toBe("accepted");
    expect(savedOver({ stored, sent: naming(5000) })).toEqual(REFUSED);
  });

  /** @scenario "A complete row is saved however many stored rows look like it" */
  it("saves complete rows that each look like many large ones", () => {
    const inJudge = (outputs: unknown[]) =>
      boardWith({ ...EMPTY, runId: "run-1", targetOutputs: { judge: outputs } });
    const savedWith = (valuesPerRow: number) => {
      const looks = (row: number) => ({
        list: Array.from({ length: valuesPerRow }, (_none, at) => at),
        across: row % 10,
        down: Math.floor(row / 10) % 10,
      });
      const stored = Array.from({ length: 1000 }, (_none, row) => ({ ...looks(row), row }));
      const sent = Array.from({ length: 100 }, (_none, row) => looks(row));
      return acceptedBoard({ sent: inJudge(sent), stored: inJudge(stored) });
    };

    expect(savedWith(1000).kind).toBe("accepted");
  });
});
