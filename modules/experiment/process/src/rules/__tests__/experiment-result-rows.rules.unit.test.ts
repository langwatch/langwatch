/** A board's results row by row, and the verdicts that each row holds. */
import type { PersistedResults } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import { rowsByColumn } from "../experiment-result-rows.rules.ts";
import {
  asStored,
  boardWith,
  COST,
  EMPTY,
  FIRST,
  REFUSED,
  resultsOf,
  SECOND,
} from "./experiment-board-acceptance.fixture.ts";

describe("given an evaluator whose name is a number", () => {
  const judgedBy = (verdicts: unknown[]): PersistedResults => ({
    ...EMPTY,
    runId: "run-1",
    evaluatorResults: { agent: { "1023": verdicts } },
  });
  const costly = [1, 2].map((score) => ({ status: "processed", score, cost: COST }));
  const saved = (sent: unknown[]) =>
    acceptedBoard({ sent: boardWith(judgedBy(sent)), stored: boardWith(judgedBy(costly)) });

  /** @scenario "A small save cannot hold up the server" */
  it("holds one entry in each row, and no place for the numbers below it", () => {
    const rows = rowsByColumn(judgedBy([1, 0])).get("agent");

    expect(rows?.map(({ verdicts }) => verdicts)).toEqual([
      new Map([["1023", 1]]),
      new Map([["1023", 0]]),
    ]);
  });

  /** @scenario "Complete results that move are saved as sent" */
  it("saves its complete verdicts when they are reordered", () => {
    const sent = costly.toReversed();

    expect(asStored(saved(sent))).toEqual(judgedBy(sent));
  });

  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps its stored verdicts when the save lacks their cost", () => {
    const sent = costly.map(({ cost: _cost, ...verdict }) => verdict);

    expect(asStored(saved(sent))).toEqual(judgedBy(costly));
  });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses its verdicts without their cost when they are reordered", () => {
    const sent = costly.map(({ cost: _cost, ...verdict }) => verdict).toReversed();

    expect(saved(sent)).toEqual(REFUSED);
  });
});

describe("given a column with two evaluators", () => {
  const results = resultsOf([FIRST, SECOND]);
  const exact = results.evaluatorResults.agent?.exact ?? [];
  const judgedBy = (evaluators: Record<string, unknown[]>): PersistedResults => ({
    ...results,
    evaluatorResults: { agent: evaluators },
  });

  /** @scenario "A cleared cell is saved as cleared" */
  it("stores no verdict of the one that a save removes while the rows stay", () => {
    const sent = judgedBy({ exact });

    const answer = acceptedBoard({
      sent: boardWith(sent),
      stored: boardWith(judgedBy({ exact, close: exact })),
    });

    expect(asStored(answer)).toEqual(sent);
  });
});
