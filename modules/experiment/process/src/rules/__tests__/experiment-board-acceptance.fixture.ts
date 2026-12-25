/** A stored board, saves over it, and the rows both are made of. */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
  type TargetRowMetadata,
} from "@langwatch/experiment-contract";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";

export const PLACEHOLDER = "[REDACTED]";
const column = { inputs: [], outputs: [], mappings: {} };
export const FAILURE = {
  code: "agent_unreachable",
  kind: "agent_unreachable",
  retryable: true,
  meta: {},
  httpStatus: 502,
  fault: "customer" as const,
  reasons: [],
};
export const COST = { currency: "USD", amount: 0.003 };

export const EMPTY: PersistedResults = {
  targetOutputs: {},
  targetMetadata: {},
  evaluatorResults: {},
  errors: {},
};

export const boardWith = (results?: PersistedResults): PersistedEvaluationsV3State => ({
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
export const REFUSED: Answer = { kind: "refused" };

export const boardOf = (answer: Answer): PersistedEvaluationsV3State => {
  if (answer.kind === "refused") throw new Error("the save was refused");
  return answer.board;
};

/** The results of an accepted board as JSON holds them. */
export const asStored = (answer: Answer): PersistedResults => {
  const { results } = boardOf(answer);
  if (!results) throw new Error("the board holds no results");
  return persistedResultsSchema.parse(JSON.parse(JSON.stringify(results)));
};

/** An answer and the time it took, for saves that once held up the server for many seconds. */
export const timed = <Answered>(run: () => Answered): { answer: Answered; seconds: number } => {
  const start = performance.now();
  const answer = run();
  return { answer, seconds: (performance.now() - start) / 1000 };
};

/** As many rows as evaluators, and not one verdict: under 100 KB as JSON. */
export const manyEmptyEvaluators = (): PersistedResults => ({
  ...EMPTY,
  targetOutputs: { agent: Array.from({ length: 6000 }, () => null) },
  evaluatorResults: {
    agent: Object.fromEntries(Array.from({ length: 6000 }, (_none, at) => [`e${at}`, []])),
  },
});

/** One row of the "agent" column, as a run leaves it. */
export type Row = {
  output?: unknown;
  metadata?: TargetRowMetadata;
  error?: string;
  verdict?: Record<string, unknown>;
};

export const resultsOf = (rows: Row[], runId = "run-1"): PersistedResults => ({
  runId,
  targetOutputs: { agent: rows.map(({ output }) => output ?? null) },
  targetMetadata: { agent: rows.map(({ metadata }) => metadata ?? null) },
  errors: { agent: rows.map(({ error }) => error ?? null) },
  evaluatorResults: { agent: { exact: rows.map(({ verdict }) => verdict ?? null) } },
});
export const savedOver = ({
  stored,
  sent,
  runId,
}: {
  stored: Row[];
  sent: Row[];
  runId?: string;
}): Answer =>
  acceptedBoard({ sent: boardWith(resultsOf(sent, runId)), stored: boardWith(resultsOf(stored)) });

export const FIRST: Row = {
  output: "One",
  metadata: { cost: 0.02, duration: 120, traceId: "trace-1" },
  verdict: { status: "processed", passed: true, details: "Matches", cost: COST },
};
export const SECOND: Row = {
  output: "Two",
  metadata: { cost: 0.05, duration: 80, traceId: "trace-2" },
  verdict: { status: "processed", passed: false, details: "Differs", cost: COST },
};
export const NEW: Row = { output: "New", metadata: { duration: 3, traceId: "trace-9" } };
