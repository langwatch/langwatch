import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { SimulationStoredErrorRepository } from "../repositories/simulation-stored-error.repository.ts";
import { redactedSimulationRun } from "../rules/simulation-stored-error.rules.ts";

const logger = createLogger("langwatch:scenario:stored-error-redaction");

/** Rewrites stored simulation runs whose error texts still hold a key-shaped string. */
export class SimulationStoredErrorRedactionService {
  static create({
    storedErrors,
    traces,
  }: {
    storedErrors: SimulationStoredErrorRepository;
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): SimulationStoredErrorRedactionService {
    return new SimulationStoredErrorRedactionService(storedErrors, traces);
  }

  private constructor(
    private readonly storedErrors: SimulationStoredErrorRepository,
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
      redact: redactedSimulationRun,
      logKept: (kept) => logger.info(kept, "stored-error cleanup kept rows as they were"),
      ...params,
    });
  }
}
