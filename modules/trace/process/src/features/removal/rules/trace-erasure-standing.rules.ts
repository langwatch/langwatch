import type { TraceErasureRequestState } from "./trace-erasure-request.rules.ts";
import { nextRetryNumber } from "./trace-erasure-request.rules.ts";

/** One recorded failure: an owner's chunk, or a project's marking when `chunkIndex` is absent. */
export type TraceErasureFailure = {
  requestId: string;
  projectId: string;
  /** The owner that gave up, or the marking step. */
  owner: string;
  chunkIndex?: number;
  failedAt: number;
};

/**
 * Whether the failure still waits for a Retry: `settled` once a later retry took it up or the work
 * got done, `behind` while the request's row has not folded it yet.
 */
export function erasureFailureStanding({
  record,
  failure,
}: {
  record: Pick<TraceErasureRequestState, "status" | "timeline" | "progress">;
  failure: TraceErasureFailure;
}): "waiting" | "settled" | "behind" {
  const isRetried = record.timeline.some(
    ({ kind, at }) => kind === "retried" && at >= failure.failedAt,
  );
  if (record.status === "done" || isRetried) return "settled";
  const project = record.progress[failure.projectId];
  if (failure.chunkIndex === undefined) {
    if (project?.markingFailure) return "waiting";
    return project && project.chunkCount !== null ? "settled" : "behind";
  }
  const chunk = project?.chunks[String(failure.chunkIndex)];
  if (chunk?.failure?.owners.includes(failure.owner)) return "waiting";
  return chunk?.erasedBy.includes(failure.owner) ? "settled" : "behind";
}

/** Whether it is the first failure since the last Retry, the one its requester is emailed for. */
export function isFirstErasureFailure({
  timeline,
  failure,
}: Pick<TraceErasureRequestState, "timeline"> & { failure: TraceErasureFailure }): boolean {
  const lastRetry = timeline.findLastIndex(({ kind }) => kind === "retried");
  const first = timeline.slice(lastRetry + 1).find(({ kind }) => kind === "failed");
  return (
    first?.at === failure.failedAt &&
    first.projectId === failure.projectId &&
    first.owner === failure.owner
  );
}

/** One email per round: every failure until the next Retry shares this key. */
export function erasureFailedEmailKey({
  requestId,
  timeline,
}: Pick<TraceErasureRequestState, "requestId" | "timeline">): string {
  return `trace-erasure-failed:${requestId}:${nextRetryNumber({ timeline }) - 1}`;
}
