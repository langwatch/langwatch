/** A sent board brought up to date with what another writer stored since it was read. */
import type { PersistedResults } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { rebasedBoard } from "../experiment-board-rebase.rules.ts";
import {
  asStored,
  boardWith,
  EMPTY,
  FIRST,
  manyEmptyEvaluators,
  NEW,
  PLACEHOLDER,
  resultsOf,
  type Row,
  SECOND,
  timed,
} from "./experiment-board-acceptance.fixture.ts";

const READ = [FIRST, SECOND];
const NEWER: Row = {
  output: "Newer",
  metadata: { cost: 0.09, duration: 7, traceId: "trace-7" },
  verdict: { status: "processed", passed: true, details: "Newer" },
};
const FIRST_TEXTLESS: Row = {
  ...FIRST,
  output: PLACEHOLDER,
  verdict: { ...FIRST.verdict, details: PLACEHOLDER },
};
const FIRST_COSTLESS: Row = { ...FIRST, metadata: { duration: 120, traceId: "trace-1" } };

const rebased = ({
  sent,
  read = resultsOf(READ),
  stored,
}: {
  sent: PersistedResults;
  read?: PersistedResults;
  stored: PersistedResults;
}): PersistedResults =>
  asStored({
    kind: "accepted",
    board: rebasedBoard({
      sent: boardWith(sent),
      read: boardWith(read),
      stored: boardWith(stored),
    }),
  });

describe("given a run stored its results after the board was read", () => {
  const stored = resultsOf([NEWER, SECOND], "run-7");

  /** @scenario "A save over a board that moved reads the stored results again" */
  it.each([
    { copy: "a complete copy", row: FIRST },
    { copy: "a copy without its texts", row: FIRST_TEXTLESS },
    { copy: "a copy without its cost", row: FIRST_COSTLESS },
  ])("takes the run's result over $copy", ({ row }) => {
    expect(rebased({ sent: resultsOf([row, SECOND]), stored })).toEqual(stored);
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it.each([
    { change: "ran a cell again", rows: [FIRST, NEW], kept: [NEWER, NEW] },
    { change: "cleared a cell", rows: [FIRST, {}], kept: [NEWER, {}] },
    { change: "removed a row", rows: [FIRST], kept: [NEWER] },
    { change: "ran the same cell again", rows: [NEW, SECOND], kept: [NEW, SECOND] },
  ])("keeps what the save changed when it $change", ({ rows, kept }) => {
    const { targetOutputs, targetMetadata } = rebased({ sent: resultsOf(rows), stored });

    const { targetOutputs: outputs, targetMetadata: metadata } = resultsOf(kept);
    expect({ targetOutputs, targetMetadata }).toEqual({
      targetOutputs: outputs,
      targetMetadata: metadata,
    });
  });
});

describe("given a save that changed the error of an incomplete result", () => {
  const edited = (row: Row): Row => ({ ...row, error: "Edited" });
  const metadata = { cost: 0.02, duration: 120, traceId: "trace-1" };
  const partial: Row = { output: { reply: "Paris", score: 1 }, metadata };
  const textless: Row = { output: { reply: PLACEHOLDER, score: 1 }, metadata };

  /** @scenario "A save over a board that moved keeps a newer result over an incomplete one" */
  it.each([
    { lacking: "its cost", read: FIRST, sent: FIRST_COSTLESS },
    { lacking: "one text", read: partial, sent: textless },
    {
      lacking: "one text, and has no trace",
      read: { output: partial.output },
      sent: { output: textless.output },
    },
  ])("takes the newer result over one without $lacking", ({ read, sent }) => {
    const stored = resultsOf([NEWER], "run-7");

    expect(rebased({ sent: resultsOf([edited(sent)]), read: resultsOf([read]), stored })).toEqual(
      stored,
    );
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it("keeps the change where the result was not replaced", () => {
    const { errors } = rebased({
      sent: resultsOf([edited(FIRST_COSTLESS), SECOND]),
      stored: resultsOf([FIRST, NEWER], "run-7"),
    });

    expect(errors).toEqual({ agent: ["Edited", null] });
  });
});

describe("given an evaluator without a verdict in one row when the board was read", () => {
  const { verdict } = FIRST;
  const judgedBy = (exact: unknown[]): PersistedResults => ({
    ...resultsOf(READ),
    evaluatorResults: { agent: { exact } },
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it.each([
    { cell: "an empty cell", exact: [verdict, null] },
    { cell: "no cell", exact: [verdict] },
  ])("keeps the evaluator away once removed, though $cell was filled", ({ exact }) => {
    const { evaluatorResults } = rebased({
      sent: { ...resultsOf(READ), evaluatorResults: {} },
      read: judgedBy(exact),
      stored: judgedBy([verdict, SECOND.verdict]),
    });

    expect(evaluatorResults).toEqual({});
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it.each([
    { cell: "an empty cell", exact: [verdict, null] },
    { cell: "no cell", exact: [verdict] },
  ])("takes the newer verdict where the save still holds $cell", ({ exact }) => {
    const stored = judgedBy([verdict, SECOND.verdict]);

    const result = rebased({ sent: judgedBy(exact), read: judgedBy(exact), stored });

    expect(result.evaluatorResults).toEqual(stored.evaluatorResults);
  });
});

describe("given another writer added a row after the board was read", () => {
  const read = resultsOf([FIRST]);
  const stored = resultsOf([FIRST, SECOND]);

  /** @scenario "A save over a board that moved reads the stored results again" */
  it("keeps a removed evaluator away from the added row", () => {
    const { evaluatorResults, targetOutputs } = rebased({
      sent: { ...read, evaluatorResults: {} },
      read,
      stored,
    });

    expect({ evaluatorResults, targetOutputs }).toEqual({
      evaluatorResults: {},
      targetOutputs: stored.targetOutputs,
    });
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it("takes the added row's verdict of an evaluator the save still holds", () => {
    const { evaluatorResults } = rebased({ sent: read, read, stored });

    expect(evaluatorResults).toEqual(stored.evaluatorResults);
  });
});

describe("given a small save with many rows and many evaluators that hold no verdict", () => {
  /** @scenario "A small save cannot hold up the server" */
  it("takes no time for each evaluator in each row", () => {
    const sent = manyEmptyEvaluators();

    const { answer, seconds } = timed(() => rebased({ sent, read: sent, stored: sent }));

    expect(answer).toEqual(sent);
    expect(seconds).toBeLessThan(5);
  });
});

describe("given a column that got its first results after the board was read", () => {
  /** @scenario "A save over a board that moved reads the stored results again" */
  it("adds them to the save", () => {
    const stored = resultsOf(READ);

    expect(rebased({ sent: EMPTY, read: EMPTY, stored })).toEqual({ ...stored, errors: {} });
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it("leaves them out when the save no longer has the column", () => {
    const board = { ...boardWith(EMPTY), targets: [] };

    const { results } = rebasedBoard({
      sent: board,
      read: boardWith(EMPTY),
      stored: boardWith(resultsOf(READ)),
    });

    expect(results?.targetOutputs).toEqual({});
  });
});
