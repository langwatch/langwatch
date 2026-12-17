/**
 * The key a verdict is saved under must be the key the next run's carried copy of the cell gets,
 * through the real run folding and the real carried-board service.
 * @see specs/experiment-result-feedback.feature
 */
import { describe, expect, it } from "vitest";

import {
  reorderLikeJsonb,
  sampleEntry,
  sampleEvent,
  storedByCarryOver,
  storedByLiveRun,
} from "../../__tests__/support/carry-over-cell.ts";
import { getResultKey } from "../../rules/experiment-result-feedback-key.rules.ts";

const throughJsonText = async (board: unknown) =>
  JSON.parse(JSON.stringify(reorderLikeJsonb(board)));

describe("a verdict's key across a carry-over", () => {
  /** @scenario "A carried copy of a cell gets the key it was saved under" */
  it.each([
    ["a traced cell", sampleEvent()],
    ["a cell with no trace", sampleEvent({ traceId: undefined })],
  ])("is the same for %s after the board reorders its keys", async (_name, event) => {
    const live = storedByLiveRun({ event, datasetEntry: sampleEntry });

    const carried = await storedByCarryOver({
      event,
      datasetEntry: sampleEntry,
      copy: throughJsonText,
    });

    expect(getResultKey(carried)).toBe(getResultKey(live));
  });

  it("is another key when the carried output is not the stored one", async () => {
    const live = storedByLiveRun({ event: sampleEvent(), datasetEntry: sampleEntry });

    const carried = await storedByCarryOver({
      event: sampleEvent({ output: { text: "Something else" } }),
      datasetEntry: sampleEntry,
      copy: throughJsonText,
    });

    expect(getResultKey(carried)).not.toBe(getResultKey(live));
  });
});
