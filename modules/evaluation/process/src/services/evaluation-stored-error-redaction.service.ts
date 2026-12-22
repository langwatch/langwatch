import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationStoredErrorRepository } from "../repositories/evaluation-stored-error.repository.ts";
import { redactedEvaluationRun } from "../rules/evaluation-stored-error.rules.ts";

/** Rewrites stored evaluation runs whose error texts still hold a key-shaped string. */
export class EvaluationStoredErrorRedactionService {
  static create({
    storedErrors,
    traces,
  }: {
    storedErrors: EvaluationStoredErrorRepository;
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): EvaluationStoredErrorRedactionService {
    return new EvaluationStoredErrorRedactionService(storedErrors, traces);
  }

  private constructor(
    private readonly storedErrors: EvaluationStoredErrorRepository,
    private readonly traces: Pick<TraceApi, "findErasedTraceIds">,
  ) {}

  redact(params: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: unknown;
    save: (report: StoredErrorRedactionReport) => Promise<void>;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      findErasedTraceIds: ({ tenantId, traceIds }) =>
        this.traces.findErasedTraceIds({ projectId: tenantId, traceIds, strict: true }),
      redact: redactedEvaluationRun,
      ...params,
    });
  }
}
