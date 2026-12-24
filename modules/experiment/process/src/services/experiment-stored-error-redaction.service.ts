import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { ExperimentStoredErrorRepository } from "../repositories/experiment-stored-error.repository.ts";
import { redactedExperimentResult } from "../rules/experiment-stored-error.rules.ts";

/** Rewrites stored experiment results whose error texts still hold a key-shaped string. */
export class ExperimentStoredErrorRedactionService {
  static create({
    storedErrors,
    traces,
  }: {
    storedErrors: ExperimentStoredErrorRepository;
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): ExperimentStoredErrorRedactionService {
    return new ExperimentStoredErrorRedactionService(storedErrors, traces);
  }

  private constructor(
    private readonly storedErrors: ExperimentStoredErrorRepository,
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
      redact: redactedExperimentResult,
      ...params,
    });
  }
}
