/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationStoredErrorRow } from "../../repositories/evaluation-stored-error.repository.ts";
import { MemoryEvaluationStoredErrorRepository } from "../../repositories/memory/memory.evaluation-stored-error.repository.ts";
import { EvaluationStoredErrorRedactionService } from "../evaluation-stored-error-redaction.service.ts";

const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcd1234wxyz"}.`;

const run = (
  key: string,
  overrides: Partial<EvaluationStoredErrorRow> = {},
): EvaluationStoredErrorRow => ({
  key,
  traceIds: [],
  version: "1000",
  status: "error",
  error: null,
  errorDetails: null,
  lastAttemptError: null,
  details: null,
  ...overrides,
});

describe("EvaluationStoredErrorRedactionService over the memory runs", () => {
  /** @scenario "Stored evaluator errors written before the fix are redacted by a background step" */
  it("adds a redacted version of a leaked run, keeps the old one, and skips judge explanations", async () => {
    const storedErrors = MemoryEvaluationStoredErrorRepository.create();
    storedErrors.store({ tenantId: "p1", row: run("e1", { error: LEAKED, errorDetails: LEAKED }) });
    storedErrors.store({
      tenantId: "p1",
      row: run("e2", { status: "processed", details: "token count: 1234" }),
    });
    const service = EvaluationStoredErrorRedactionService.create({
      storedErrors,
      traces: createApiFixture<TraceApi>({ findErasedTraceIds: async () => [] }),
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

    const [leaked, judged] = storedErrors.findLatest({ tenantId: "p1" });
    expect(leaked).toMatchObject({
      version: "1001",
      error: "Error code: 401 - Incorrect API key provided: [redacted]",
      errorDetails: "Error code: 401 - Incorrect API key provided: [redacted]",
    });
    expect(judged!.details).toBe("token count: 1234");
    expect([first.rowsRewritten, second.rowsRewritten]).toEqual([1, 0]);
  });

  it("keeps a version whose copy would tie with another week's, and redacts the newer one", async () => {
    const storedErrors = MemoryEvaluationStoredErrorRepository.create();
    const tenantId = "p1";
    storedErrors.store({ tenantId, week: 202601, row: run("e1", { error: LEAKED }) });
    storedErrors.store({
      tenantId,
      week: 202602,
      row: run("e1", { error: LEAKED, version: "1001" }),
    });

    const report = await EvaluationStoredErrorRedactionService.create({
      storedErrors,
      traces: createApiFixture<TraceApi>({ findErasedTraceIds: async () => [] }),
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => {},
    });

    expect(report.keptRows).toEqual([{ tenantId, key: "e1" }]);
    expect(report.rowsRewritten).toBe(1);
    expect(storedErrors.findLatest({ tenantId, week: 202601 })).toEqual([
      run("e1", { error: LEAKED }),
    ]);
    expect(storedErrors.findLatest({ tenantId })[0]).toMatchObject({
      version: "1002",
      error: "Error code: 401 - Incorrect API key provided: [redacted]",
    });
  });
});
