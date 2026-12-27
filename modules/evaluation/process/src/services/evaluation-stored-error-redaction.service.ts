import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";
import {
  deleteExpiredStoredErrors,
  listStoredErrorLeftovers,
  type StoredErrorLeftovers,
  type StoredErrorLeftoversPage,
  type StoredErrorLeftoversQuery,
  surveyStoredErrors,
} from "@langwatch/evaluation-contract/stored-error-leftovers";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationStoredErrorRepository } from "../repositories/evaluation-stored-error.repository.ts";
import { redactedEvaluationRun } from "../rules/evaluation-stored-error.rules.ts";

const logger = createLogger("langwatch:evaluation:stored-error-redaction");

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
    onlyTenantId?: string;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      findErasedTraceIds: ({ tenantId, traceIds }) =>
        this.traces.findErasedTraceIds({ projectId: tenantId, traceIds, strict: true }),
      redact: redactedEvaluationRun,
      logKept: (kept) => logger.info(kept, "stored-error cleanup kept rows as they were"),
      ...params,
    });
  }

  /** Counts a project's rows that still hold a key, and why each is kept. */
  survey(params: { tenantId: string; signal: AbortSignal }): Promise<StoredErrorLeftovers> {
    return surveyStoredErrors({ ...this.leftovers, ...params });
  }

  /** Deletes a project's rows that hold a key and are past their retention, and counts them. */
  deleteExpired(params: { tenantId: string; signal: AbortSignal }): Promise<number> {
    return deleteExpiredStoredErrors({ ...this.leftovers, ...params });
  }

  listLeftovers(query: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage> {
    return listStoredErrorLeftovers({ ...this.leftovers, ...query });
  }

  private get leftovers() {
    return { rows: this.storedErrors, redact: redactedEvaluationRun };
  }
}
