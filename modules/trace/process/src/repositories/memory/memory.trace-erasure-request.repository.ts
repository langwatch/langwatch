import type { StoredProjection, StoredProjectionRead } from "@langwatch/eventing";

import {
  type FinishedTraceErasure,
  type TraceErasureRequestRecord,
  TraceErasureRequestRepository,
} from "../../features/removal/repositories/trace-erasure-request.repository.ts";
import type { TraceErasureRequestState } from "../../features/removal/rules/trace-erasure-request.rules.ts";

/** The erasure requests' folded rows, in memory. */
export class MemoryTraceErasureRequestRepository extends TraceErasureRequestRepository {
  readonly #rows = new Map<string, StoredProjection<TraceErasureRequestState>>();

  static create(): MemoryTraceErasureRequestRepository {
    return new MemoryTraceErasureRequestRepository();
  }

  async getProjection({
    requestId,
  }: {
    requestId: string;
  }): Promise<StoredProjectionRead<TraceErasureRequestState>> {
    const projection = this.#rows.get(requestId);
    return projection ? { kind: "folded", projection } : { kind: "empty" };
  }

  async storeProjection({
    projection,
  }: {
    projection: StoredProjection<TraceErasureRequestState>;
  }): Promise<void> {
    this.#rows.set(projection.state.requestId, projection);
  }

  async findByOrganization({
    organizationId,
    limit,
  }: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]> {
    return [...this.#rows.values()]
      .filter((projection) => projection.state.organizationId === organizationId)
      .toSorted((a, b) => b.state.requestedAt - a.state.requestedAt)
      .slice(0, limit)
      .map(recordOf);
  }

  async findById({
    organizationId,
    requestId,
  }: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null> {
    const projection = this.#rows.get(requestId);
    if (!projection || projection.state.organizationId !== organizationId) return null;
    return recordOf(projection);
  }

  async findFinished({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<FinishedTraceErasure[]> {
    return [...this.#rows.values()]
      .map((projection) => projection.state)
      .filter((state) => state.organizationId === organizationId && state.status === "done");
  }

  async findFailed({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<TraceErasureRequestRecord[]> {
    return [...this.#rows.values()]
      .filter(({ state }) => state.organizationId === organizationId && state.status === "failed")
      .toSorted(
        (a, b) =>
          a.state.requestedAt - b.state.requestedAt ||
          (a.state.requestId < b.state.requestId ? -1 : 1),
      )
      .map(recordOf);
  }
}

function recordOf(
  projection: StoredProjection<TraceErasureRequestState>,
): TraceErasureRequestRecord {
  return { ...projection.state, lastAppliedEventId: projection.cursor.eventId };
}
