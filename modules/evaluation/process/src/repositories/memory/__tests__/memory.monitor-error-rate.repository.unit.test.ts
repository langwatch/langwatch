/**
 * @vitest-environment node
 * @see modules/evaluation/specs/monitor-error-rate.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryMonitorErrorRateRepository } from "../memory.monitor-error-rate.repository.ts";

const KEY = { projectId: "project-1", monitorId: "monitor-1", monitorRevision: 1 };
const NOW = 1_792_922_700_000;
const REFUSED = { ...KEY, outcome: "error" as const, errorMessage: "Key refused" };

describe("MemoryMonitorErrorRateRepository.findTopErrors()", () => {
  /** @scenario "The most common error is reported with its cause" */
  it("reads each message with its newest cause inside the hour", async () => {
    const repository = MemoryMonitorErrorRateRepository.create();
    const later = NOW + 10 * 60_000;
    await repository.record({ ...REFUSED, errorCause: "evaluator_error", now: NOW });
    await repository.record({ ...REFUSED, errorCause: "evaluator_credential_invalid", now: later });

    expect(await repository.findTopErrors({ ...KEY, now: later })).toEqual([
      { message: "Key refused", cause: "evaluator_credential_invalid" },
    ]);
  });

  it("forgets a cause counted before the hour", async () => {
    const repository = MemoryMonitorErrorRateRepository.create();
    const later = NOW + 2 * 60 * 60_000;
    await repository.record({ ...REFUSED, errorCause: "evaluator_error", now: NOW });
    await repository.record({ ...REFUSED, now: later });

    expect(await repository.findTopErrors({ ...KEY, now: later })).toEqual([
      { message: "Key refused", cause: null },
    ]);
  });
});
