/**
 * The dataset row ids a fire writes: a first fire keeps the id it always had, a fire of a reused
 * trace id gets ids of its own that every retry of it repeats.
 * @see modules/automation/specs/unmatchable-conditions.feature
 */
import { describe, expect, it } from "vitest";

import { datasetRowIdOf } from "../trace-fire-reuse.rules.ts";

describe("datasetRowIdOf", () => {
  /** @scenario "A reused trace id adds dataset rows of its own beside the earlier fire's rows" */
  it("keeps a first fire's id, and names a re-fire by the earlier fire", () => {
    const first = datasetRowIdOf({ triggerId: "t", traceId: "x", index: 0 });
    const refire = datasetRowIdOf({ triggerId: "t", traceId: "x", lapsedFireAtMs: 1000, index: 0 });
    const retry = datasetRowIdOf({ triggerId: "t", traceId: "x", lapsedFireAtMs: 1000, index: 0 });

    expect(first).toBe("t-x-0");
    expect(refire).not.toBe(first);
    expect(retry).toBe(refire);
  });
});
