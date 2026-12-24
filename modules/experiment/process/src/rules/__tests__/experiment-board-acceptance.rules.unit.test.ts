/** What a save may store over the results already held. */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
  type TargetRowMetadata,
} from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard, newBoard } from "../experiment-board-acceptance.rules.ts";

const PLACEHOLDER = "[REDACTED]";
const column = { inputs: [], outputs: [], mappings: {} };
const FAILURE = {
  code: "agent_unreachable",
  kind: "agent_unreachable",
  retryable: true,
  meta: {},
  httpStatus: 502,
  fault: "customer" as const,
  reasons: [],
};
const cost = { currency: "USD", amount: 0.003 };

const STORED: PersistedResults = {
  runId: "run-1",
  targetOutputs: {
    agent: ["Forty two", null, null, { reply: "Forty two" }],
    judge: [{ status: "processed", score: 0.2, details: "Too low", cost }],
  },
  targetMetadata: {
    agent: [
      { cost: 0.02, duration: 120, traceId: "trace-1" },
      { duration: 9 },
      { domainError: FAILURE },
    ],
  },
  evaluatorResults: {
    agent: {
      exact: [
        { status: "processed", passed: true, details: "Matches", cost },
        { status: "error", error_type: "Judge", details: "No answer", traceback: ["line 1"] },
      ],
    },
  },
  errors: { agent: [null, "Provider refused", null] },
};
const EMPTY: PersistedResults = {
  targetOutputs: {},
  targetMetadata: {},
  evaluatorResults: {},
  errors: {},
};

const boardWith = (results?: PersistedResults): PersistedEvaluationsV3State => ({
  name: "Support",
  activeDatasetId: "inline-1",
  datasets: [],
  evaluators: [],
  targets: [
    { id: "agent", type: "prompt", ...column },
    { id: "judge", type: "evaluator", ...column },
  ],
  ...(results ? { results } : {}),
});

type Answer = ReturnType<typeof acceptedBoard>;
const REFUSED: Answer = { kind: "refused" };

const boardOf = (answer: Answer): PersistedEvaluationsV3State => {
  if (answer.kind === "refused") throw new Error("the save was refused");
  return answer.board;
};

/** The results of an accepted board as JSON holds them. */
const asStored = (answer: Answer): PersistedResults => {
  const { results } = boardOf(answer);
  if (!results) throw new Error("the board holds no results");
  return persistedResultsSchema.parse(JSON.parse(JSON.stringify(results)));
};

const accepted = (sent: Partial<PersistedResults>) =>
  acceptedBoard({ sent: boardWith({ ...EMPTY, ...sent }), stored: boardWith(STORED) });

const saved = (sent: Partial<PersistedResults>): PersistedResults => asStored(accepted(sent));

const COSTLESS: PersistedResults = {
  ...STORED,
  targetOutputs: {
    ...STORED.targetOutputs,
    judge: [{ status: "processed", score: 0.2, details: "Too low" }],
  },
  targetMetadata: {
    agent: [{ duration: 120, traceId: "trace-1" }, { duration: 9 }, { domainError: FAILURE }],
  },
  evaluatorResults: {
    agent: {
      exact: [
        // A streamed verdict says null where a stored one says nothing.
        { status: "processed", passed: true, details: "Matches", cost: null },
        { status: "error", error_type: "Judge", details: "No answer", traceback: ["line 1"] },
      ],
    },
  },
};
const failedVerdict = {
  status: "error",
  error_type: PLACEHOLDER,
  details: PLACEHOLDER,
  traceback: [],
};
const TEXTLESS: PersistedResults = {
  runId: "run-1",
  targetOutputs: {
    agent: [PLACEHOLDER, null, null, { reply: PLACEHOLDER }],
    judge: [{ status: "processed", score: 0.2, details: PLACEHOLDER, cost }],
  },
  targetMetadata: {
    agent: [{ cost: 0.02, duration: 120, traceId: "trace-1" }, { duration: 9 }, {}],
  },
  evaluatorResults: {
    agent: {
      exact: [{ status: "processed", passed: true, details: PLACEHOLDER, cost }, failedVerdict],
    },
  },
  errors: { agent: [null, PLACEHOLDER, PLACEHOLDER] },
};
const BARE: PersistedResults = {
  ...TEXTLESS,
  targetOutputs: {
    ...TEXTLESS.targetOutputs,
    judge: [{ status: "processed", score: 0.2, details: PLACEHOLDER }],
  },
  targetMetadata: { agent: [{ duration: 120, traceId: "trace-1" }, { duration: 9 }, {}] },
  evaluatorResults: {
    agent: { exact: [{ status: "processed", passed: true, details: PLACEHOLDER }, failedVerdict] },
  },
};

/** Placeholders that stand for nothing stored. */
const UNPLACED: { name: string; sent: Partial<PersistedResults> }[] = [
  { name: "an output", sent: { targetOutputs: { agent: [null, null, PLACEHOLDER, null] } } },
  { name: "a new row", sent: { targetOutputs: { agent: [null, null, null, null, PLACEHOLDER] } } },
  { name: "another column", sent: { targetOutputs: { late: [{ a: PLACEHOLDER }] } } },
  { name: "an error", sent: { errors: { agent: [PLACEHOLDER, null, null, null] } } },
  {
    name: "a verdict",
    sent: { evaluatorResults: { agent: { other: [{ details: PLACEHOLDER }, null, null, null] } } },
  },
];

describe("given a stored board with results", () => {
  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it.each([
    { without: "costs", sent: COSTLESS },
    { without: "texts", sent: TEXTLESS },
    { without: "both", sent: BARE },
  ])("keeps every stored cell when the copy is without $without", ({ sent }) => {
    expect(saved(sent)).toEqual(STORED);
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps an evaluator column's verdict once the column is gone from the board", () => {
    const sent = { ...boardWith(BARE), targets: [] };
    const stored = { ...boardWith(STORED), targets: [] };

    const { results } = boardOf(acceptedBoard({ sent, stored }));

    expect(results?.targetOutputs).toEqual(STORED.targetOutputs);
  });

  /** @scenario "A cell that differs is saved as sent" */
  it("saves another output, cost, error and verdict", () => {
    const sent: PersistedResults = {
      runId: "run-2",
      targetOutputs: { agent: ["Forty three", "Now answered"] },
      targetMetadata: { agent: [{ duration: 80, traceId: "trace-2" }, { cost: 0.5 }] },
      evaluatorResults: { agent: { exact: [{ status: "processed", passed: false }] } },
      errors: { agent: [null, null, "Timed out"] },
    };

    expect(saved(sent)).toEqual(sent);
  });

  /** @scenario "A cleared cell is saved as cleared" */
  it("stores nothing for a cell sent empty", () => {
    const stored = saved({
      targetOutputs: { agent: [null, null, null, { reply: PLACEHOLDER }] },
      targetMetadata: { agent: [null] },
      evaluatorResults: { agent: { exact: [null] } },
      errors: { agent: [null, null] },
    });

    expect(stored).toEqual({
      targetOutputs: { agent: [null, null, null, { reply: "Forty two" }] },
      targetMetadata: { agent: [null] },
      evaluatorResults: { agent: { exact: [null] } },
      errors: { agent: [null, null] },
    });
  });

  /** @scenario "A cell run again does not take the earlier run's details" */
  it("does not bring a failure back beside a new output", () => {
    const { targetOutputs, targetMetadata } = saved({
      targetOutputs: { agent: [null, null, "Answered"] },
      targetMetadata: { agent: [null, null, {}] },
    });

    expect(targetOutputs.agent?.[2]).toBe("Answered");
    expect(targetMetadata.agent?.[2]).toEqual({});
  });

  /** @scenario "A placeholder that may stand for another result refuses the save" */
  it.each(UNPLACED)("refuses $name whose placeholder stands for nothing stored", ({ sent }) => {
    expect(accepted(sent)).toEqual(REFUSED);
  });

  /** @scenario "A cell that differs is saved as sent" */
  it("saves an output that has a placeholder among real values", () => {
    const targetOutputs = { agent: [{ name: PLACEHOLDER, answer: "Forty three" }] };

    expect(saved({ targetOutputs }).targetOutputs).toEqual(targetOutputs);
  });
});

/** One row of the "agent" column, as a run leaves it. */
type Row = {
  output?: unknown;
  metadata?: TargetRowMetadata;
  error?: string;
  verdict?: Record<string, unknown>;
};

const resultsOf = (rows: Row[], runId = "run-1"): PersistedResults => ({
  runId,
  targetOutputs: { agent: rows.map(({ output }) => output ?? null) },
  targetMetadata: { agent: rows.map(({ metadata }) => metadata ?? null) },
  errors: { agent: rows.map(({ error }) => error ?? null) },
  evaluatorResults: { agent: { exact: rows.map(({ verdict }) => verdict ?? null) } },
});
const savedOver = ({ stored, sent, runId }: { stored: Row[]; sent: Row[]; runId?: string }) =>
  acceptedBoard({ sent: boardWith(resultsOf(sent, runId)), stored: boardWith(resultsOf(stored)) });

const FIRST: Row = {
  output: "One",
  metadata: { cost: 0.02, duration: 120, traceId: "trace-1" },
  verdict: { status: "processed", passed: true, details: "Matches", cost },
};
const SECOND: Row = {
  output: "Two",
  metadata: { cost: 0.05, duration: 80, traceId: "trace-2" },
  verdict: { status: "processed", passed: false, details: "Differs", cost },
};
const SECOND_COSTLESS: Row = { ...SECOND, metadata: { duration: 80, traceId: "trace-2" } };
const NEW: Row = { output: "New", metadata: { duration: 3, traceId: "trace-9" } };

describe("given a save that holds the whole results", () => {
  /** @scenario "Complete results that move are saved as sent" */
  it.each([
    { change: "a row is deleted", sent: [SECOND] },
    { change: "a row is deleted and its place left empty", sent: [SECOND, {}] },
    { change: "rows are reordered", sent: [SECOND, FIRST] },
    { change: "a row is inserted", sent: [NEW, FIRST, SECOND] },
    { change: "a cell is cleared", sent: [FIRST, {}] },
    { change: "a cell is run again", sent: [NEW, SECOND] },
  ])("saves it as sent when $change", ({ sent }) => {
    expect(asStored(savedOver({ stored: [FIRST, SECOND], sent }))).toEqual(resultsOf(sent));
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves rows that moved when their run recorded no costs", () => {
    const other: Row = { output: "Three", metadata: { duration: 4, traceId: "trace-3" } };

    const result = savedOver({ stored: [NEW, other], sent: [other, NEW] });

    expect(asStored(result)).toEqual(resultsOf([other, NEW]));
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("stores nothing of a column that was deleted", () => {
    const sent = { ...STORED, targetOutputs: { agent: STORED.targetOutputs.agent ?? [] } };

    expect(saved(sent)).toEqual(sent);
  });
});

const HELD = [FIRST, SECOND];
const NEWER_VERDICT = { status: "processed", passed: false, details: PLACEHOLDER };
const RERUN: Row = {
  output: PLACEHOLDER,
  metadata: { cost: 0.07, duration: 5, traceId: "trace-9" },
  verdict: NEWER_VERDICT,
};
const RERUN_FAILED: Row = { error: PLACEHOLDER, metadata: { domainError: FAILURE } };

describe("given a run's placeholder row before the run has written its own", () => {
  /** @scenario "A run's placeholder keeps the stored result until the run writes its own" */
  it.each([
    { name: "another run", row: RERUN, runId: "run-2" },
    { name: "another run without a trace", row: RERUN_FAILED, runId: "run-2" },
    { name: "a new trace in the same run", row: RERUN, runId: "run-1" },
  ])("keeps the stored row whole for $name", ({ row, runId }) => {
    const result = savedOver({ stored: HELD, sent: [row, SECOND], runId });

    expect(asStored(result)).toEqual(resultsOf(HELD));
  });

  /** @scenario "A run's placeholder keeps the stored result until the run writes its own" */
  it("keeps the stored verdict of a run that has sent none yet", () => {
    const result = saved({
      runId: "run-2",
      targetOutputs: { agent: [PLACEHOLDER] },
      targetMetadata: { agent: [{ duration: 5, traceId: "trace-9" }] },
    });

    expect(result).toEqual({
      ...EMPTY,
      runId: "run-1",
      targetOutputs: { agent: ["Forty two"] },
      targetMetadata: { agent: [STORED.targetMetadata.agent?.[0]] },
      evaluatorResults: { agent: { exact: [STORED.evaluatorResults.agent?.exact?.[0]] } },
    });
  });

  /** @scenario "A run's placeholder keeps the stored result until the run writes its own" */
  it("keeps the stored row when an evaluator answers again in the same run", () => {
    const running: Row[] = [{ ...FIRST, verdict: { status: "running" } }];

    const result = savedOver({ stored: running, sent: [{ ...FIRST, verdict: NEWER_VERDICT }] });

    expect(asStored(result)).toEqual(resultsOf(running));
  });
});

describe("given a run's placeholder row that is not a stored result", () => {
  /** @scenario "A run's placeholder over an empty cell is saved empty" */
  it("empties the placeholders where nothing is stored", () => {
    const verdict = { status: "processed", passed: true };

    const result = savedOver({
      stored: [FIRST, {}],
      sent: [FIRST, { ...RERUN, verdict }],
      runId: "run-2",
    });

    expect(asStored(result)).toEqual(resultsOf([FIRST, { verdict }]));
  });

  /** @scenario "A board is saved each time while a run's result is awaited" */
  it.each([
    { name: "a stored result", held: HELD, kept: [FIRST, NEW] },
    { name: "no stored result", held: [{}, {}], kept: [{}, NEW] },
  ])("saves again over $name", ({ held, kept }) => {
    const sent = [RERUN_FAILED, NEW];

    const first = savedOver({ stored: held, sent, runId: "run-2" });
    const second = acceptedBoard({
      sent: boardWith(resultsOf(sent, "run-2")),
      stored: boardOf(first),
    });

    expect(asStored(first)).toEqual(resultsOf(kept));
    expect(asStored(second)).toEqual(resultsOf(kept));
  });

  /** @scenario "A placeholder that may stand for another result refuses the save" */
  it("refuses a row whose trace is stored at another row", () => {
    const sent = [{ ...SECOND, output: PLACEHOLDER }, SECOND];

    expect(savedOver({ stored: HELD, sent, runId: "run-2" })).toEqual(REFUSED);
  });
});

describe("given a placeholder beside a stored row that failed", () => {
  /** @scenario "A placeholder that may stand for another result refuses the save" */
  it.each([
    { name: "with metadata", failed: { duration: 9, domainError: FAILURE }, ok: SECOND },
    { name: "without metadata", failed: undefined, ok: { output: "Two" } },
  ])("refuses another row's new failure $name", ({ failed, ok }) => {
    const stored: Row[] = [{ error: "Provider refused", metadata: failed }, ok];
    const sent: Row[] = [
      { error: PLACEHOLDER, metadata: failed && { duration: 9 } },
      { error: PLACEHOLDER, metadata: {} },
    ];

    expect(savedOver({ stored, sent })).toEqual(REFUSED);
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

describe("given a row without its cost", () => {
  /** @scenario "A row without its cost that is stored at another row refuses the save" */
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

describe("given a stored evaluator error with a code", () => {
  const verdict = { status: "error", error_type: "EvaluatorError", traceback: [] };
  const failed: Row = {
    ...FIRST,
    verdict: { ...verdict, details: "Judge timed out after 30s", domainError: FAILURE },
  };

  /** @scenario "An evaluator error keeps its stored message" */
  it.each([
    { name: "without the code", code: {} },
    { name: "with the code", code: { domainError: FAILURE } },
  ])("keeps the stored verdict when the save words it $name", ({ code }) => {
    const worded = { ...verdict, details: "This row couldn't be run", ...code };
    const sent: Row[] = [{ ...FIRST, verdict: worded }];

    expect(asStored(savedOver({ stored: [failed], sent }))).toEqual(resultsOf([failed]));
  });

  /** @scenario "A newer verdict replaces a stored evaluator error" */
  it.each([
    { name: "a result", newer: { status: "processed", passed: true } },
    {
      name: "another failure",
      newer: { ...verdict, details: "Slow", domainError: { ...FAILURE, code: "rate_limited" } },
    },
  ])("saves $name", ({ newer }) => {
    const sent = [{ ...FIRST, verdict: newer }];

    expect(asStored(savedOver({ stored: [failed], sent }))).toEqual(resultsOf(sent));
  });
});

describe("given a large board", () => {
  /** @scenario "An unchanged board keeps every stored cell" */
  it("returns the stored cells themselves when nothing changed", () => {
    const columns = Array.from({ length: 20 }, (_none, at) => `column-${at}`);
    const each = <Cell>(cellOf: (row: number) => Cell): Record<string, Cell[]> =>
      Object.fromEntries(
        columns.map((id) => [id, Array.from({ length: 1000 }, (_none, row) => cellOf(row))]),
      );
    const verdicts = each((row) => ({ status: "processed", score: row, details: "Close" }));
    const stored: PersistedResults = {
      targetOutputs: each((row) => ({ reply: `Answer ${row}` })),
      targetMetadata: each((row) => ({ cost: 0.01, duration: row, traceId: `trace-${row}` })),
      errors: each(() => null),
      evaluatorResults: Object.fromEntries(
        columns.map((id) => [id, { exact: verdicts[id] ?? [] }]),
      ),
    };

    const { results: kept } = boardOf(
      acceptedBoard({ sent: boardWith(structuredClone(stored)), stored: boardWith(stored) }),
    );

    const replaced = columns.filter((id) =>
      [
        [kept?.targetOutputs[id], stored.targetOutputs[id]],
        [kept?.targetMetadata[id], stored.targetMetadata[id]],
        [kept?.evaluatorResults[id]?.exact, stored.evaluatorResults[id]?.exact],
      ].some(([own, held]) => !held || held.some((cell, row) => cell !== own?.[row])),
    );
    expect(replaced).toEqual([]);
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

describe("given no stored board", () => {
  /** @scenario "A new board stores no placeholder" */
  it("stores a cell empty when it holds a placeholder", () => {
    const sent = {
      ...EMPTY,
      targetOutputs: { agent: [null, PLACEHOLDER, "Real"], late: [{ a: PLACEHOLDER }] },
      targetMetadata: { agent: [null, { duration: 5 }, { duration: 6 }] },
      evaluatorResults: { agent: { other: [{ status: "processed", details: PLACEHOLDER }] } },
      errors: { late: [PLACEHOLDER] },
    };

    expect(asStored({ kind: "accepted", board: newBoard(boardWith(sent)) })).toEqual({
      targetOutputs: { agent: [null, null, "Real"], late: [null] },
      targetMetadata: { agent: [null, null, { duration: 6 }] },
      evaluatorResults: { agent: { other: [null] } },
      errors: { late: [null] },
    });
  });
});
