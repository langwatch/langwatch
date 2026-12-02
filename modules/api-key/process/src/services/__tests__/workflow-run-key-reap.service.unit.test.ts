/**
 * What the workflow-run sweep may touch: the reserved name and the clock, once.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { ExpiredKeySweep } from "../../repositories/api-key.repository.ts";
import { WorkflowRunKeyReapService } from "../workflow-run-key-reap.service.ts";

function sweepDouble(count = 0) {
  const revokeExpiredByName = vi.fn<ExpiredKeySweep["revokeExpiredByName"]>(async () => count);
  const sweep: ExpiredKeySweep = { revokeExpiredByName };
  return { sweep, revokeExpiredByName };
}

describe("the workflow run key sweep", () => {
  /** @scenario "The run's key stops working after the run ends" */
  it("asks for the reserved run-key name and the instant it read once, and counts the result", async () => {
    const { sweep, revokeExpiredByName } = sweepDouble(2);
    const now = Temporal.Instant.from("2026-01-01T00:00:00.000Z");

    const count = await WorkflowRunKeyReapService.create({ sweep, now: () => now }).reap();

    expect(count).toBe(2);
    expect(revokeExpiredByName).toHaveBeenCalledWith({
      name: "Workflow run",
      now,
      systemManagedOnly: true,
    });
  });
});
