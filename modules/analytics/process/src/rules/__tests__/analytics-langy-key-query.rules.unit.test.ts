/**
 * Which of a turn's recorded queries are its own: those that started in the turn's window.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
import { describe, expect, it } from "vitest";

import { countQueriesWithin } from "../analytics-langy-key-query.rules.ts";

describe("countQueriesWithin", () => {
  /** @scenario "A later turn's query on the same key is not counted" */
  it("leaves out a query a later turn started on the same key", () => {
    const counts = countQueriesWithin({
      entries: [
        { state: "ok", startedAt: 1_000 },
        { state: "failed", startedAt: 1_500 },
        { state: "failed", startedAt: 3_000 },
      ],
      from: 1_000,
      until: 2_000,
    });

    expect(counts).toEqual({ tried: 2, failed: 1, unconfirmed: 0 });
  });

  /** @scenario "A later turn's query on the same key is not counted" */
  it("leaves out a query started before the window", () => {
    const counts = countQueriesWithin({
      entries: [{ state: "ok", startedAt: 999 }],
      from: 1_000,
      until: 2_000,
    });

    expect(counts).toEqual({ tried: 0, failed: 0, unconfirmed: 0 });
  });

  /** @scenario "A later turn's query on the same key is not counted" */
  it("counts a query started at either end of the window, a still started one as unconfirmed", () => {
    const counts = countQueriesWithin({
      entries: [
        { state: "started", startedAt: 1_000 },
        { state: "started", startedAt: 2_000 },
      ],
      from: 1_000,
      until: 2_000,
    });

    expect(counts).toEqual({ tried: 2, failed: 0, unconfirmed: 2 });
  });
});
