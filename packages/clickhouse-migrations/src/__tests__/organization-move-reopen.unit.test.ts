/**
 * A run that opens what an earlier one closed, and loses the upgrade lease on the way.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { describe, expect, it, vi } from "vitest";

import { OrganizationMove } from "../organization-move.ts";

describe("given a run that opens what an earlier run closed", () => {
  /** @scenario "A run that lost the upgrade lease opens nothing" */
  it.each([
    { name: "before it asks the server", lostDuring: "nothing", opened: 0 },
    { name: "while the server answers", lostDuring: "answer", opened: 1 },
  ])("leaves the record alone when it loses the lease $name", async ({ lostDuring, opened }) => {
    const lease = new AbortController();
    const lost = new Error("another run took the lease");
    if (lostDuring === "nothing") lease.abort(lost);
    const openDirect = vi.fn(async () => lease.abort(lost));
    const undo = vi.fn(async () => true);

    const reopening = OrganizationMove.reopen({
      ledger: { undo },
      serving: { openDirect },
      note: "Opened again",
      signal: lease.signal,
    });

    await expect(reopening).rejects.toBe(lost);
    expect(openDirect).toHaveBeenCalledTimes(opened);
    expect(undo).not.toHaveBeenCalled();
  });
});
