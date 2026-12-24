/** What a save may store over the results already held. */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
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

/** The results of a board as JSON holds them. */
const asStored = (board: PersistedEvaluationsV3State | null): PersistedResults => {
  if (!board?.results) throw new Error("the save was refused or holds no results");
  return persistedResultsSchema.parse(JSON.parse(JSON.stringify(board.results)));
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
  {
    name: "an output of another run",
    sent: {
      targetOutputs: { agent: [PLACEHOLDER, null, null, null] },
      targetMetadata: { agent: [{ duration: 5, traceId: "trace-9" }] },
    },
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
    const sent = { ...boardWith({ ...EMPTY, targetOutputs: BARE.targetOutputs }), targets: [] };
    const stored = { ...boardWith(STORED), targets: [] };

    expect(acceptedBoard({ sent, stored })?.results?.targetOutputs).toEqual(STORED.targetOutputs);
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

  /** @scenario "A placeholder that cannot be placed refuses the save" */
  it.each(UNPLACED)("refuses $name whose placeholder stands for nothing stored", ({ sent }) => {
    expect(accepted(sent)).toBeNull();
  });

  /** @scenario "A cell that differs is saved as sent" */
  it("saves an output that has a placeholder among real values", () => {
    const targetOutputs = { agent: [{ name: PLACEHOLDER, answer: "Forty three" }] };

    expect(saved({ targetOutputs }).targetOutputs).toEqual(targetOutputs);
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

    expect(asStored(newBoard(boardWith(sent)))).toEqual({
      targetOutputs: { agent: [null, null, "Real"], late: [null] },
      targetMetadata: { agent: [null, null, { duration: 6 }] },
      evaluatorResults: { agent: { other: [null] } },
      errors: { late: [null] },
    });
  });
});
