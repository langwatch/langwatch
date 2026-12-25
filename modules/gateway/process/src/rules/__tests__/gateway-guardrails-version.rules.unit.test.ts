import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { editedAt } from "../gateway-guardrails-version.rules.ts";

describe("editedAt", () => {
  /** @scenario "Two edits in one millisecond leave two versions" */
  it("is one millisecond after a row that is not older than the clock", () => {
    const readAt = nowInstant().add({ milliseconds: 60_000 });

    expect(editedAt({ readAt }).getTime()).toBe(readAt.epochMilliseconds + 1);
  });

  it("is the time of the edit for an older row", () => {
    const now = nowInstant().epochMilliseconds;

    expect(
      editedAt({ readAt: nowInstant().subtract({ milliseconds: 60_000 }) }).getTime(),
    ).toBeGreaterThanOrEqual(now);
  });
});
