/** Spec: modules/evaluation/specs/evaluation-service.feature */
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

    const [leaked, judged] = storedErrors.findLatest({ tenantId: "p1" });
    expect(leaked).toMatchObject({
      version: "1001",
      error: "Error code: 401 - Incorrect API key provided: [redacted]",
      errorDetails: "Error code: 401 - Incorrect API key provided: [redacted]",
    });
    expect(judged!.details).toBe("token count: 1234");
    expect([first.rowsRewritten, second.rowsRewritten]).toEqual([1, 0]);
  });
});
