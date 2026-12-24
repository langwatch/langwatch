/** Spec: modules/experiment/specs/experiment-error-redaction.feature */
import { describe, expect, it } from "vitest";

import type { ExperimentStoredErrorRow } from "../../repositories/experiment-stored-error.repository.ts";
import { MemoryExperimentStoredErrorRepository } from "../../repositories/memory/memory.experiment-stored-error.repository.ts";
import { ExperimentStoredErrorRedactionService } from "../experiment-stored-error-redaction.service.ts";

const LEAKED = "AuthenticationError: invalid x-api-key sk-ant-api03-abcd1234wxyz";
const REDACTED = "AuthenticationError: invalid x-api-key [redacted]";

const result = (
  projectionId: string,
  overrides: Partial<ExperimentStoredErrorRow> = {},
): ExperimentStoredErrorRow => ({
  key: `run_1\u0000${projectionId}`,
  runId: "run_1",
  projectionId,
  traceIds: [],
  version: "1000",
  evaluationStatus: "error",
  targetError: null,
  evaluationDetails: null,
  ...overrides,
});

describe("ExperimentStoredErrorRedactionService over the memory results", () => {
  /** @scenario "Batch evaluation errors stored before the fix are redacted by a background step" */
  it("redacts target errors and errored judge details, never a judge's explanation", async () => {
    const storedErrors = MemoryExperimentStoredErrorRepository.create();
    storedErrors.store({ tenantId: "p1", row: result("a", { targetError: LEAKED }) });
    storedErrors.store({ tenantId: "p1", row: result("b", { evaluationDetails: LEAKED }) });
    storedErrors.store({
      tenantId: "p1",
      row: result("c", { evaluationStatus: "processed", evaluationDetails: "token: 1234 used" }),
    });
    const service = ExperimentStoredErrorRedactionService.create({
      storedErrors,
      traces: { findErasedTraceIds: async () => [] },
    });
    const redact = () =>
      service.redact({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        save: async () => {},
      });

    const first = await redact();
    const second = await redact();

    const [target, judge, explained] = storedErrors.findLatest({ tenantId: "p1" });
    expect(target!.targetError).toBe(REDACTED);
    expect(judge!.evaluationDetails).toBe(REDACTED);
    expect(explained!.evaluationDetails).toBe("token: 1234 used");
    expect([first.rowsRewritten, second.rowsRewritten]).toEqual([2, 0]);
  });

  /** @scenario "Erasing an older result's trace leaves a newer result of another trace" */
  it("keeps a newer result of another trace when the older one's trace is erased", async () => {
    const storedErrors = MemoryExperimentStoredErrorRepository.create();
    const newer = result("a", {
      traceIds: ["trace_newer"],
      version: String(Date.UTC(2026, 11, 20)),
    });
    storedErrors.store({
      tenantId: "p1",
      row: result("a", { targetError: LEAKED, traceIds: ["trace_older"] }),
    });
    storedErrors.store({ tenantId: "p1", row: newer });

    await ExperimentStoredErrorRedactionService.create({
      storedErrors,
      traces: { findErasedTraceIds: async () => ["trace_older"] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => {},
    });

    expect(storedErrors.findLatest({ tenantId: "p1" })).toEqual([newer]);
  });

  /** @scenario "Batch evaluation errors stored before the fix are redacted by a background step" */
  it("keeps a result on its week's last millisecond, as the ClickHouse results do", async () => {
    const storedErrors = MemoryExperimentStoredErrorRepository.create();
    const lastMillisecond = String(Date.UTC(2026, 11, 20) - 1);
    storedErrors.store({
      tenantId: "p1",
      row: result("a", { targetError: LEAKED, version: lastMillisecond }),
    });

    const report = await ExperimentStoredErrorRedactionService.create({
      storedErrors,
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => {},
    });

    expect(report.rowsKept).toBe(1);
    expect(storedErrors.findLatest({ tenantId: "p1" })[0]!.targetError).toBe(LEAKED);
  });
});
