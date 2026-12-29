/** What an earlier request queued of an old trace: all of it, or its spans without evaluations. */
export type TraceImportProgress = "queued" | "spans_queued";

/**
 * What claiming an old trace for one import request answered: free to send, on its way in another
 * request, or how far an earlier one came. A store that gives no answer leaves the trace free.
 */
export type TraceImportClaim = "free" | "sending" | TraceImportProgress;

type ClaimsOfProject = Readonly<{ projectId: string; claimIds: readonly string[] }>;

/**
 * The import door's own duplicate claim, one short-lived key a trace: an import holds millions of
 * spans, and the worker looks for repeats in the event log itself (ADR-289). A claim id is the
 * trace id and which parts the trace holds: one with other parts is sent on its own.
 */
export abstract class TraceImportClaimRepository {
  /** One answer per claim id, in order; a free one is held for this request, the `owner`. */
  abstract claim(claims: ClaimsOfProject & { owner: string }): Promise<TraceImportClaim[]>;

  /** Notes how far the traces came, for the next request that sends them. */
  abstract mark(claims: ClaimsOfProject & { as: TraceImportProgress }): Promise<void>;

  /**
   * Frees the traces that did not get queued, so the sender may send them again. One the owner no
   * longer holds, because its hold ran out and another request took it, is left alone.
   */
  abstract release(claims: ClaimsOfProject & { owner: string }): Promise<void>;

  /** The share of its memory limit the queue's store uses; 0 when it has no limit or no answer. */
  abstract getMemoryUse(): Promise<number>;
}
