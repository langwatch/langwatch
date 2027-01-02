/** Page actions saved from a complete or an incomplete copy of the stored results. */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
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

type Metadata = PersistedResults["targetMetadata"][string][number];
type Cell = { output?: unknown; metadata?: Metadata; error?: string; verdict?: unknown };
type Action = (results: PersistedResults) => PersistedResults;

const verdictOf = (details: string) => ({ status: "processed", passed: true, details, cost: 0.01 });

/** Two columns of three rows, each cell with a verdict. */
const boardResults = (texts: string[]): PersistedResults => {
  const metadata = (id: string) =>
    texts.map((_text, row) => ({ cost: 0.02, duration: row, traceId: `${id}-${row}` }));
  const verdicts = texts.map((text) => verdictOf(`About ${text}`));
  return {
    runId: "run-1",
    targetOutputs: { agent: texts, other: texts.map((text) => ({ reply: text })) },
    targetMetadata: { agent: metadata("agent"), other: metadata("other") },
    errors: { agent: texts.map(() => null), other: texts.map(() => null) },
    evaluatorResults: { agent: { exact: verdicts }, other: { exact: verdicts } },
  };
};
const IDENTIFIED = boardResults(["One", "Two", "Three"]);
const BOARDS = [
  { board: "a board", stored: IDENTIFIED },
  { board: "an old board without metadata", stored: { ...IDENTIFIED, targetMetadata: {} } },
  {
    board: "an old board whose rows are alike",
    stored: { ...boardResults(["Yes", "Yes", "Yes"]), targetMetadata: {} },
  },
];

const eachCell = <From, To>(lists: Record<string, From[]>, change: (cell: From) => To) =>
  Object.fromEntries(Object.entries(lists).map(([id, list]) => [id, list.map(change)]));

/** The same results without their texts and costs. */
const incomplete: Action = (results) => ({
  ...results,
  targetOutputs: eachCell(results.targetOutputs, (output) =>
    typeof output === "string" ? PLACEHOLDER : { reply: PLACEHOLDER },
  ),
  targetMetadata: eachCell(results.targetMetadata, (metadata) => {
    const { cost: _cost, ...rest } = metadata ?? {};
    return rest;
  }),
  evaluatorResults: Object.fromEntries(
    Object.keys(results.evaluatorResults).map((id) => [
      id,
      {
        exact: (results.evaluatorResults[id]?.exact ?? []).map(() => ({
          status: "processed",
          passed: true,
          details: PLACEHOLDER,
        })),
      },
    ]),
  ),
});
const COPIES: { copy: string; copyOf: Action }[] = [
  { copy: "complete", copyOf: (results) => results },
  { copy: "incomplete", copyOf: incomplete },
];

const withRow = <Value>(list: Value[] | undefined, row: number, value: Value): Value[] =>
  Object.assign([...(list ?? [])], { [row]: value });

/** One cell of the "agent" column of a run that started, as the page's store holds it. */
const withCell =
  (row: number, { output, metadata, error, verdict }: Cell): Action =>
  (results) => ({
    runId: "run-2",
    targetOutputs: {
      ...results.targetOutputs,
      agent: withRow(results.targetOutputs.agent, row, output),
    },
    targetMetadata: {
      ...results.targetMetadata,
      agent: withRow(results.targetMetadata.agent, row, metadata),
    },
    errors: { ...results.errors, agent: withRow(results.errors.agent, row, error) },
    evaluatorResults: {
      ...results.evaluatorResults,
      agent: { exact: withRow(results.evaluatorResults.agent?.exact, row, verdict) },
    },
  });

const ANSWERED: Cell = {
  output: "New",
  metadata: { cost: 0.07, duration: 40, traceId: "trace-9" },
  verdict: verdictOf("About New"),
};
const withVerdict =
  (row: number, verdict: unknown): Action =>
  (results) => ({
    ...results,
    runId: "run-2",
    evaluatorResults: {
      ...results.evaluatorResults,
      agent: { exact: withRow(results.evaluatorResults.agent?.exact, row, verdict) },
    },
  });

/** Dataset rows and columns are edited beside the results, which stay as they were. */
const ACTIONS: { action: string; act: Action }[] = [
  { action: "adds, edits, deletes or reorders dataset rows", act: (results) => results },
  { action: "adds, edits or removes a column", act: (results) => results },
  { action: "runs a cell again, not answered yet", act: withCell(1, {}) },
  { action: "runs a cell again, answered", act: withCell(1, ANSWERED) },
  {
    action: "runs a cell again, failed",
    act: withCell(1, { error: "Timed out", metadata: { domainError: FAILURE } }),
  },
  { action: "runs an evaluator again, not answered", act: withVerdict(1, { status: "running" }) },
  { action: "runs an evaluator again, answered", act: withVerdict(1, verdictOf("Again")) },
  {
    action: "runs a column again, one row answered",
    act: (results) =>
      [withCell(0, ANSWERED), withCell(1, {}), withCell(2, {})].reduce(
        (held, act) => act(held),
        results,
      ),
  },
  {
    action: "runs the board again, one row answered",
    act: () =>
      withCell(
        0,
        ANSWERED,
      )({ targetOutputs: {}, targetMetadata: {}, errors: {}, evaluatorResults: {} }),
  },
];

/** The results as JSON carries them: a cell without a value is null. */
const asJson = (results: PersistedResults): PersistedResults =>
  persistedResultsSchema.parse(JSON.parse(JSON.stringify(results)));
const boardWith = (results: PersistedResults): PersistedEvaluationsV3State => ({
  name: "Support",
  activeDatasetId: "inline-1",
  datasets: [],
  evaluators: [],
  targets: ["agent", "other"].map((id) => ({
    id,
    type: "prompt",
    inputs: [],
    outputs: [],
    mappings: {},
  })),
  results: asJson(results),
});
const savedOver = ({ stored, sent }: { stored: PersistedResults; sent: PersistedResults }) => {
  const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });
  return answer.kind === "refused" ? undefined : answer.board.results;
};

describe.each(BOARDS)("given $board", ({ stored }) => {
  describe.each(COPIES)("when the save holds $copy results", ({ copyOf }) => {
    /** @scenario "A page action saves over complete and incomplete results" */
    it.each(ACTIONS)("saves when it $action", ({ act }) => {
      expect(savedOver({ stored, sent: act(copyOf(stored)) })).toEqual(asJson(act(stored)));
    });
  });
});

const FAILED: Cell = { error: PLACEHOLDER, metadata: { domainError: FAILURE } };

/** What is stored once each save has been made over the one before it. */
const savedInTurn = ({ stored, saves }: { stored: PersistedResults; saves: PersistedResults[] }) =>
  saves.reduce<PersistedResults[]>((held, sent) => {
    const results = savedOver({ stored: held.at(-1) ?? stored, sent });
    if (!results) throw new Error(`save ${held.length + 1} was refused`);
    return [...held, results];
  }, []);

describe.each(BOARDS)("given $board saved while a run is still to answer", ({ stored }) => {
  describe.each(COPIES)("when the save holds $copy results", ({ copyOf }) => {
    /** @scenario "A failure in a cell saved empty waits for the run to write it" */
    it("keeps the cell empty when it then fails", () => {
      const copy = copyOf(stored);
      const saves = [withCell(1, {})(copy), withCell(1, FAILED)(copy), withCell(1, FAILED)(copy)];

      const cleared = asJson(withCell(1, {})(stored));
      expect(savedInTurn({ stored, saves })).toEqual([cleared, cleared, cleared]);
    });

    /** @scenario "A verdict saved as running waits for the run to write it" */
    it("keeps the verdict running when the evaluator then answers", () => {
      const copy = copyOf(stored);
      const answer = withVerdict(1, { ...verdictOf(PLACEHOLDER), passed: false })(copy);
      const saves = [withVerdict(1, { status: "running" })(copy), answer, answer];

      const running = asJson(withVerdict(1, { status: "running" })(stored));
      expect(savedInTurn({ stored, saves })).toEqual([running, running, running]);
    });
  });
});

describe("given a board run again and saved with one column answered", () => {
  const nothing = { targetOutputs: {}, targetMetadata: {}, errors: {}, evaluatorResults: {} };
  const answered = withCell(0, ANSWERED)(nothing);

  /** @scenario "A failure in a cell saved empty waits for the run to write it" */
  it("keeps the first cell of another column empty when it fails", () => {
    const failed = {
      ...answered,
      errors: { ...answered.errors, other: [PLACEHOLDER] },
      targetMetadata: { ...answered.targetMetadata, other: [{ domainError: FAILURE }] },
    };

    const [, second] = savedInTurn({ stored: IDENTIFIED, saves: [answered, failed] });

    expect(second).toEqual(
      asJson({
        ...answered,
        errors: { ...answered.errors, other: [null] },
        targetMetadata: { ...answered.targetMetadata, other: [null] },
      }),
    );
  });
});

describe("given a cell run again and an incomplete copy of its new result", () => {
  const written = withCell(1, ANSWERED)(IDENTIFIED);

  /** @scenario "A page action saves over complete and incomplete results" */
  it("keeps the new result once the run has written it", () => {
    expect(savedOver({ stored: written, sent: incomplete(written) })).toEqual(asJson(written));
  });

  /** @scenario "A run's placeholder keeps the stored result until the run writes its own" */
  it("keeps the earlier result until the run has written it", () => {
    expect(savedOver({ stored: IDENTIFIED, sent: incomplete(written) })).toEqual(
      asJson(IDENTIFIED),
    );
  });
});
