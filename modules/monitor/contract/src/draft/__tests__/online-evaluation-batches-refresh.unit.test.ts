/** @see modules/monitor/specs/online-evaluation-editor-batch-level.feature */
import { describe, expect, it } from "vitest";

import { batchesRefreshMsOf } from "../online-evaluation-batch.ts";

describe("batchesRefreshMsOf", () => {
  /** @scenario "The Batches section reads its windows again while it is open" */
  it("reads every 15 seconds while a window judges, else every minute, none yet included", () => {
    expect(batchesRefreshMsOf([{ status: "judged" }, { status: "running" }])).toBe(15_000);
    expect(batchesRefreshMsOf([{ status: "judged" }])).toBe(60_000);
    expect(batchesRefreshMsOf([])).toBe(60_000);
    expect(batchesRefreshMsOf(undefined)).toBe(60_000);
  });
});
