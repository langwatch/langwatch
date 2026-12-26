import { createLogger } from "@langwatch/observability";
import { counter, type CounterHandle } from "@langwatch/observability/metrics";

import type { TraceErasureFailure } from "../rules/trace-erasure-standing.rules.ts";

export const TRACE_ERASURE_FAILURES_METRIC_NAME = "trace_erasure_failures_total";

const logger = createLogger("langwatch:trace:erasure-alert");

/**
 * Tells our own alerts that part of a GDPR erasure waits for a Retry (ADR-217): one count and one
 * error line per recorded failure, whether or not its requester can be emailed.
 */
export class TraceErasureAlertService {
  static create(): TraceErasureAlertService {
    return new TraceErasureAlertService(
      counter({
        name: TRACE_ERASURE_FAILURES_METRIC_NAME,
        description:
          "Parts of GDPR erasure requests given up after their retries, by the owner that failed; " +
          "each waits for a Retry.",
      }),
    );
  }

  private constructor(private readonly failures: CounterHandle) {}

  recordFailure({
    organizationId,
    failure: { requestId, projectId, owner, chunkIndex },
  }: {
    organizationId: string;
    failure: TraceErasureFailure;
  }): void {
    this.failures.inc({ owner });
    logger.error(
      { requestId, organizationId, projectId, owner, chunkIndex },
      "a GDPR erasure request failed and waits for a retry",
    );
  }
}
