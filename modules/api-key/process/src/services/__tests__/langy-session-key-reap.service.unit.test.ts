/**
 * What the Langy session-key sweep may touch: the reserved name and the clock, once.
 * Spec: modules/api-key/specs/api-key.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { ExpiredKeySweep } from "../../repositories/api-key.repository.ts";
import { LangySessionKeyReapService } from "../langy-session-key-reap.service.ts";

function sweepDouble(count = 0) {
  const revokeExpiredByName = vi.fn<ExpiredKeySweep["revokeExpiredByName"]>(async () => count);
  const sweep: ExpiredKeySweep = { revokeExpiredByName };
  return { sweep, revokeExpiredByName };
}

describe("the Langy session key sweep", () => {
  /** @scenario "The sweep retires elapsed Langy session keys" */
  it("asks for the reserved Langy session name and the instant it read once, and counts the result", async () => {
    const { sweep, revokeExpiredByName } = sweepDouble(3);
    const now = Temporal.Instant.from("2026-01-01T00:00:00.000Z");

    const count = await LangySessionKeyReapService.create({ sweep, now: () => now }).reap();

    expect(count).toBe(3);
    expect(revokeExpiredByName).toHaveBeenCalledWith({ name: "Langy session", now });
  });
});
