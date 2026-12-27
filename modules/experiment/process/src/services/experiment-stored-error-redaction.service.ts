import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { ExperimentStoredErrorRepository } from "../repositories/experiment-stored-error.repository.ts";
import { redactedExperimentResult } from "../rules/experiment-stored-error.rules.ts";

const logger = createLogger("langwatch:experiment:stored-error-redaction");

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
    onlyTenantId?: string;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      findErasedTraceIds: ({ tenantId, traceIds }) =>
        this.traces.findErasedTraceIds({ projectId: tenantId, traceIds, strict: true }),
      redact: redactedExperimentResult,
      logKept: (kept) => logger.info(kept, "stored-error cleanup kept rows as they were"),
      ...params,
    });
  }
}
