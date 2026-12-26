import {
  type ErasureRetryResult,
  type FailedTraceErasure,
  type FailedTraceErasureApi,
  TraceErasureRequestNotFoundError,
} from "@langwatch/trace-contract";

import type {
  TraceErasureRequestReader,
  TraceErasureRequestRecord,
} from "../repositories/trace-erasure-request.repository.ts";
import {
  failedChunks,
  failedMarkings,
  nextRetryNumber,
} from "../rules/trace-erasure-request.rules.ts";
import type { TraceErasureRecoveryService } from "./trace-erasure-recovery.service.ts";

type TraceErasureFailedServiceDeps = {
  requests: Pick<TraceErasureRequestReader, "findFailed" | "findById">;
  recovery: Pick<TraceErasureRecoveryService, "retryFailedChunks">;
};

/**
 * The failed erasure requests staff see and retry (ADR-217 §9). An answer never holds the stored
 * error, the person's ID, the reference or a trace ID: they are the organization's own.
 */
export class TraceErasureFailedService implements FailedTraceErasureApi {
  private constructor(private readonly deps: TraceErasureFailedServiceDeps) {}

  static create(deps: TraceErasureFailedServiceDeps): TraceErasureFailedService {
    return new TraceErasureFailedService(deps);
  }

  async findFailedErasures({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<FailedTraceErasure[]> {
    return (await this.deps.requests.findFailed({ organizationId })).map(failedErasureOf);
  }

  async retryFailedErasure({
    organizationId,
    requestId,
    callerUserId,
  }: {
    organizationId: string;
    requestId: string;
    callerUserId: string;
  }): Promise<ErasureRetryResult> {
    const record = await this.deps.requests.findById({ organizationId, requestId });
    if (!record) throw new TraceErasureRequestNotFoundError(requestId);
    return this.deps.recovery.retryFailedChunks({ record, callerUserId });
  }
}

/** When a Retry left a part that had just failed, the wait began with a failure before it. */
function failuresWaiting(
  timeline: TraceErasureRequestRecord["timeline"],
): TraceErasureRequestRecord["timeline"] {
  const lastRetry = timeline.findLastIndex(({ kind }) => kind === "retried");
  const isFailure = ({ kind }: (typeof timeline)[number]) => kind === "failed";
  const since = timeline.slice(lastRetry + 1).filter(isFailure);
  return since.length > 0 ? since : timeline.filter(isFailure).slice(-1);
}

function failedErasureOf(record: TraceErasureRequestRecord): FailedTraceErasure {
  const chunks = failedChunks({ progress: record.progress });
  const stopped = new Set(
    failedMarkings({ progress: record.progress }).map(({ projectId }) => projectId),
  );
  const projectIds = new Set([...chunks.map(({ projectId }) => projectId), ...stopped]);
  return {
    requestId: record.requestId,
    requestedAt: record.requestedAt,
    failedAt: failuresWaiting(record.timeline)[0]?.at ?? null,
    retries: nextRetryNumber({ timeline: record.timeline }) - 1,
    traceCount: record.traceCount,
    erasedTraceCount: record.erasedTraceCount,
    projects: [...projectIds].toSorted().map((projectId) => {
      const inProject = chunks.filter((chunk) => chunk.projectId === projectId);
      return {
        projectId,
        failedChunks: inProject.length,
        failedOwners: [...new Set(inProject.flatMap(({ owners }) => owners))].toSorted(),
        isMarkingStopped: stopped.has(projectId),
      };
    }),
  };
}
