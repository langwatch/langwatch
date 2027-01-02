/** How much a save may compare with stored rows that are no longer at their place. */
import type { PersistedResults, TargetRowMetadata } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { acceptedBoard } from "../experiment-board-acceptance.rules.ts";
import { type ComparisonLimit, comparisonLimit } from "../experiment-comparison-limit.rules.ts";
import { EMPTY_ROW, rowsByColumn } from "../experiment-result-rows.rules.ts";
import { holdsAmbiguousRow } from "../experiment-unidentified-rows.rules.ts";
import {
  asStored,
  boardWith,
  EMPTY,
  FAILURE,
  PLACEHOLDER,
  REFUSED,
  type Row,
  savedOver,
} from "./experiment-board-acceptance.fixture.ts";

type Columns = Record<string, unknown[]>;
type WideResults = {
  heldAs: string;
  fields: number;
  sentRows: number;
  resultsIn: (columns: Columns) => PersistedResults;
};

const asOutputs = (columns: Columns): PersistedResults => ({
  ...EMPTY,
  runId: "run-1",
  targetOutputs: columns,
});
const asVerdicts = (columns: Columns): PersistedResults => ({
  ...EMPTY,
  runId: "run-1",
  evaluatorResults: Object.fromEntries(
    Object.entries(columns).map(([id, verdicts]) => [id, { "1023": verdicts }]),
  ),
});

describe("given a pair of rows that is read twice", () => {
  /** @scenario "A save that needs too many comparisons is refused" */
  it("counts the second reading only", () => {
    const limit = comparisonLimit();
    const pair = { sent: { ...EMPTY_ROW }, stored: { ...EMPTY_ROW } };

    expect(limit.counterFor(pair)).toBeUndefined();
    expect(limit.counterFor(pair)).toBe(limit.count);
  });
});

describe("given wide failed results that differ in their details only", () => {
  const failedWith = (fields: number) => {
    const values = Object.fromEntries(Array.from({ length: fields }, (_none, at) => [`f${at}`, 1]));
    return (row: number) => ({
      status: "error",
      domainError: FAILURE,
      ...values,
      details: `Failure ${row}`,
    });
  };

  /** @scenario "A save that needs too many comparisons is refused" */
  it.each<WideResults>([
    { heldAs: "outputs", fields: 240, sentRows: 5, resultsIn: asOutputs },
    { heldAs: "outputs", fields: 600, sentRows: 2, resultsIn: asOutputs },
    { heldAs: "verdicts", fields: 240, sentRows: 5, resultsIn: asVerdicts },
  ])("refuses $sentRows rows of $fields fields as $heldAs", ({ fields, sentRows, resultsIn }) => {
    const failed = failedWith(fields);
    const own = Array.from({ length: sentRows }, (_none, row) => failed(row));
    const savedWithout = (removedRows: number) => {
      const gone = Array.from({ length: removedRows }, (_none, row) => ({
        ...failed(sentRows + row),
        reason: "Slow",
      }));
      const judge = own.map((result) => ({ ...result, reason: "Slow" }));
      return acceptedBoard({
        sent: boardWith(resultsIn({ judge: own })),
        stored: boardWith(resultsIn({ judge, gone })),
      });
    };

    expect(savedWithout(10).kind).toBe("accepted");
    expect(savedWithout(300)).toEqual(REFUSED);
  });
});

describe("given 400 rows of one output, told apart by nine pass or fail evaluators", () => {
  /** @scenario "A complete row is saved however many stored rows look like it" */
  it("saves the complete board with one evaluator cleared", () => {
    const ROWS = 400;
    const evaluators = Array.from({ length: 9 }, (_none, bit) => ({
      name: `check-${bit}`,
      verdicts: Array.from({ length: ROWS }, (_row, row) => ({
        status: "processed",
        passed: Math.floor(row / 2 ** bit) % 2 === 1,
      })),
    }));
    const stored: PersistedResults = {
      ...asOutputs({ agent: Array.from({ length: ROWS }, () => "Yes") }),
      evaluatorResults: {
        agent: Object.fromEntries(evaluators.map(({ name, verdicts }) => [name, verdicts])),
      },
    };
    const cleared = Array.from({ length: ROWS }, () => null);
    const sent: PersistedResults = {
      ...stored,
      evaluatorResults: { agent: { ...stored.evaluatorResults.agent, "check-8": cleared } },
    };

    const answer = acceptedBoard({ sent: boardWith(sent), stored: boardWith(stored) });

    expect(asStored(answer)).toEqual(sent);
  });
});

describe("given a result with more fields than are looked up", () => {
  const places = Array.from({ length: 1500 }, (_none, at) => at);
  const rowOf = ({ order, reply }: { order: number[]; reply: string }): Row => ({
    output: { ...Object.fromEntries(order.map((at) => [`f${at}`, at])), reply },
  });

  /** @scenario "An incomplete row that is stored at another place refuses the save" */
  it("refuses it at another place without its text, its fields in another order", () => {
    const stored = [rowOf({ order: places, reply: "One" }), {}];
    const sent = [{}, rowOf({ order: places.toReversed(), reply: PLACEHOLDER })];

    expect(savedOver({ stored, sent })).toEqual(REFUSED);
  });

  /** @scenario "A save that needs too many comparisons is refused" */
  it("counts a thousand look-ups for a longer list", () => {
    const LENGTH = 5000;
    const list = Array.from({ length: LENGTH }, (_none, at) => at);
    const rowsWith = (reply: string) =>
      rowsByColumn(asOutputs({ agent: [{ list, reply }] })).get("agent") ?? [];
    let counted = 0;
    const count = (read: number): void => {
      counted += read;
    };
    const limit: ComparisonLimit = { count, counterFor: () => undefined, isPassed: () => false };
    const columns = [
      { sent: rowsWith(PLACEHOLDER), stored: [], isVerdict: false, isCopied: [false] },
    ];

    expect(holdsAmbiguousRow({ columns, displaced: rowsWith("One"), limit })).toBe(true);
    // Both lists are gone over twice. Looking up all of their values takes six times the length.
    expect(counted).toBeLessThan(5 * LENGTH);
  });
});

describe("given complete rows over 100 stored ones that differ in their cost", () => {
  const rowsOf = (metadata: TargetRowMetadata[]) =>
    rowsByColumn({
      ...asOutputs({ agent: metadata.map(() => "Yes") }),
      targetMetadata: { agent: metadata },
    }).get("agent") ?? [];
  const displaced = rowsOf(Array.from({ length: 100 }, (_none, cost) => ({ cost })));
  /** The limit is passed as soon as anything is counted. */
  const lookedUp = (metadata: TargetRowMetadata[]) => {
    let counted = 0;
    const count = (read: number): void => {
      counted += read;
    };
    const limit: ComparisonLimit = { count, counterFor: () => count, isPassed: () => counted > 0 };
    const isCopied = metadata.map(() => false);
    const columns = [{ sent: rowsOf(metadata), stored: [], isVerdict: false, isCopied }];
    const isAmbiguous = holdsAmbiguousRow({ columns, displaced, limit });
    return { isAmbiguous, counted };
  };

  /** @scenario "A save that needs too many comparisons is refused" */
  it("stops looking them up as soon as the limit is passed", () => {
    // Both are stored whole, so only the limit puts them in doubt.
    expect(lookedUp([{ cost: 1 }, { cost: 2 }]).isAmbiguous).toBe(true);
    // About one for each stored row. Finding those that say the same takes another.
    expect(lookedUp([{}]).counted).toBeLessThan(150);
  });
});

describe("given two wide results without a text over 40 wide stored ones", () => {
  const FIELDS = 200;
  const STORED_ROWS = 40;
  const values = Object.fromEntries(Array.from({ length: FIELDS }, (_none, at) => [`f${at}`, 1]));
  type Said = { length: number; said: string; reply: string };
  const rowsOf = ({ length, said, reply }: Said) => {
    const outputs = Array.from({ length }, (_none, row) => ({
      ...values,
      said: `${said} ${row}`,
      reply,
    }));
    return rowsByColumn(asOutputs({ agent: outputs })).get("agent") ?? [];
  };
  const lookedUpWithin = (mostValues: number) => {
    let counted = 0;
    const count = (read: number): void => {
      counted += read;
    };
    const limit: ComparisonLimit = {
      count,
      counterFor: () => count,
      isPassed: () => counted > mostValues,
    };
    const stored = rowsOf({ length: STORED_ROWS, said: "Answer", reply: "Hello" });
    const sent = rowsOf({ length: 2, said: "New", reply: PLACEHOLDER });
    const columns = [{ sent, stored, isVerdict: false, isCopied: [false, false] }];
    const isAmbiguous = holdsAmbiguousRow({ columns, displaced: stored, limit });
    return { isAmbiguous, counted };
  };

  /** @scenario "A save that needs too many comparisons is refused" */
  it("counts the values and names read in every stored row", () => {
    const { isAmbiguous, counted } = lookedUpWithin(Infinity);

    expect(isAmbiguous).toBe(false);
    expect(counted).toBeGreaterThan(2 * FIELDS * STORED_ROWS);
  });

  /** @scenario "A save that needs too many comparisons is refused" */
  it("is in doubt as soon as the limit is passed, with most stored rows not looked at", () => {
    const { isAmbiguous, counted } = lookedUpWithin(2000);

    expect(isAmbiguous).toBe(true);
    // About 600 for each row. All of them take about 25,000.
    expect(counted).toBeLessThan(3000);
  });
});
