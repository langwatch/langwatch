import { createLogger } from "@langwatch/observability";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { nowInstant } from "@langwatch/time";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  type TraceErasureOwner,
  type TraceErasureMarkingFinishedEventData,
  type TraceErasureTracesErasedEventData,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
  type TraceRowsErasedEventData,
  type TraceRowsEraseFailedEventData,
} from "@langwatch/trace-contract";

import { TRACE_CONTENT_MEDIA } from "../../media/services/trace-media-store.service.ts";
import type {
  TraceErasureRequestReader,
  TraceErasureRequestRecord,
} from "../repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import { isErasureComplete } from "../rules/trace-erasure-request.rules.ts";
import { TRACE_ERASURE_MARK_AGE_MS } from "../rules/trace-removal.rules.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

/** The owner this module records progress as; peers record their own (ADR-217, §9.1). */
export const TRACE_ERASURE_OWNER: TraceErasureOwner = "trace";
/** Stored Object, which holds the traces' media and erases it through its own API. */
const STORED_OBJECT_ERASURE_OWNER: TraceErasureOwner = "stored-object";

const logger = createLogger("langwatch:trace:erasure-job");

/** The request's row has not folded the event that woke the check yet; the retry finds it. */
export class TraceErasureRequestBehindError extends Error {
  constructor(requestId: string) {
    super(`The erasure request ${requestId} has not applied its latest progress yet`);
    this.name = "TraceErasureRequestBehindError";
  }
}

/** The traces' `deleted` rows are missing or too new, so a late write could still store them. */
export class TraceErasureMarksBehindError extends Error {
  constructor(requestId: string) {
    super(
      `The traces of the erasure request ${requestId} have not all been marked deleted for long enough`,
    );
    this.name = "TraceErasureMarksBehindError";
  }
}

type TraceErasureJobServiceDeps = {
  storage: Pick<TraceErasureStorageRepository, "eraseTraces">;
  removals: Pick<TraceRemovalRepository, "findErasedTraceIds">;
  requests: TraceErasureRequestReader;
  commands: TraceRemovalCommandsService;
  storedObjects: Pick<StoredObjectApi, "deleteOwnerObjects">;
  now: () => number;
};

/**
 * The worker's half of an erasure: per marked chunk, trace erases its own rows, Stored Object the
 * media, and each peer owner's fact is recorded as its progress; the request completes once every
 * owner erased every chunk. A failure throws, so the eventing retry runs that part again.
 */
export class TraceErasureJobService {
  private constructor(private readonly deps: TraceErasureJobServiceDeps) {}

  static create({
    now = () => nowInstant().epochMilliseconds,
    ...deps
  }: Omit<TraceErasureJobServiceDeps, "now"> & { now?: () => number }): TraceErasureJobService {
    return new TraceErasureJobService({ ...deps, now });
  }

  /**
   * Throws until no process can still take these traces for present: another job writes the marks
   * and may be late, and a process believes what it read before them for a while (ADR-217 §9.15).
   */
  private async assertMarksSettled({
    requestId,
    projectId,
    traceIds,
  }: Pick<
    TraceErasureTracesMarkedEventData,
    "requestId" | "projectId" | "traceIds"
  >): Promise<void> {
    const settled = await this.deps.removals.findErasedTraceIds({
      tenantId: projectId,
      traceIds,
      markedBy: this.deps.now() - TRACE_ERASURE_MARK_AGE_MS,
    });
    if (traceIds.some((traceId) => !settled.has(traceId))) {
      throw new TraceErasureMarksBehindError(requestId);
    }
  }

  /** Trace's own rows and events of a marked chunk, once its marks have settled. */
  async eraseMarkedChunk(marked: TraceErasureTracesMarkedEventData): Promise<void> {
    const { erasure } = this.deps.commands;
    const { organizationId, requestId, projectId, traceIds, chunk } = marked;
    if (!isMarkedForOwner({ marked, owner: TRACE_ERASURE_OWNER })) return;
    await this.assertMarksSettled(marked);
    await erasure.recordErasingStarted.send({
      tenantId: organizationId,
      requestId,
      projectId,
      owner: TRACE_ERASURE_OWNER,
    });
    await this.deps.storage.eraseTraces({ tenantId: projectId, traceIds });
    await erasure.recordTracesErased.send({
      tenantId: organizationId,
      requestId,
      projectId,
      owner: TRACE_ERASURE_OWNER,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
    logger.info(
      { requestId, projectId, chunkIndex: chunk.index, traceCount: traceIds.length },
      "erased a marked chunk of traces",
    );
  }

  /**
   * Stored Object's part of a marked chunk, on its own subscriber so a media failure retries only
   * the media: Stored Object erases what the traces hold, then trace records it as that owner.
   * Throws to be retried; the last delivery records the media failed instead.
   */
  async eraseMarkedMedia({
    marked,
    markedEventId,
    deliveryAttempt,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    markedEventId: string;
    deliveryAttempt?: number | undefined;
  }): Promise<void> {
    const { organizationId, requestId, projectId, traceIds, chunk } = marked;
    if (!isMarkedForOwner({ marked, owner: STORED_OBJECT_ERASURE_OWNER })) return;
    try {
      await this.assertMarksSettled(marked);
      await this.deps.storedObjects.deleteOwnerObjects({
        projectId,
        ownerKind: TRACE_CONTENT_MEDIA.ownerKind,
        ownerIds: traceIds,
      });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing a marked chunk's media after its retries; the request reads failed",
      );
      await this.recordOwnerFailed({
        owner: STORED_OBJECT_ERASURE_OWNER,
        fact: {
          requestId,
          organizationId,
          projectId,
          chunkIndex: chunk.index,
          traceIds,
          markedEventId,
          reason: traceErasureFailureReason(error),
        },
      });
      return;
    }
    await this.deps.commands.erasure.recordTracesErased.send({
      tenantId: organizationId,
      requestId,
      projectId,
      owner: STORED_OBJECT_ERASURE_OWNER,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  /** A peer owner's `lw.<owner>.trace_rows_erased` fact, folded as that owner's progress. */
  async recordOwnerErased({
    owner,
    fact,
  }: {
    owner: TraceErasureOwner;
    fact: TraceRowsErasedEventData;
  }): Promise<void> {
    const { organizationId, ...erased } = fact;
    await this.deps.commands.erasure.recordTracesErased.send({
      tenantId: organizationId,
      ...erased,
      owner,
    });
  }

  /** An owner's `lw.<owner>.trace_rows_erase_failed` fact, folded as that owner's failure. */
  async recordOwnerFailed({
    owner,
    fact,
  }: {
    owner: TraceErasureOwner;
    fact: TraceRowsEraseFailedEventData;
  }): Promise<void> {
    const { organizationId, ...failed } = fact;
    await this.deps.commands.erasure.recordErasureFailed.send({
      tenantId: organizationId,
      ...failed,
      owner,
    });
  }

  /** The same check when marking ends, which may be after the last chunk was erased. */
  async completeWhenMarked({
    organizationId,
    finished,
  }: {
    organizationId: string;
    finished: TraceErasureMarkingFinishedEventData;
  }): Promise<void> {
    const { requestId, projectId } = finished;
    const record = await this.deps.requests.findById({ organizationId, requestId });
    if (!record || (record.progress[projectId]?.chunkCount ?? null) === null) {
      throw new TraceErasureRequestBehindError(requestId);
    }
    await this.completeIfErased({ organizationId, record });
  }

  /**
   * Completes the request once its row shows every chunk erased by every owner. The row must
   * already hold the erased chunk that woke this check; until it does, the check is retried.
   */
  async completeWhenErased({
    organizationId,
    erased,
  }: {
    organizationId: string;
    erased: TraceErasureTracesErasedEventData;
  }): Promise<void> {
    const { requestId, projectId, owner, chunkIndex } = erased;
    const record = await this.deps.requests.findById({ organizationId, requestId });
    const chunk = record?.progress[projectId]?.chunks[String(chunkIndex)];
    if (!record || !chunk?.erasedBy.includes(owner)) {
      throw new TraceErasureRequestBehindError(requestId);
    }
    await this.completeIfErased({ organizationId, record });
  }

  private async completeIfErased({
    organizationId,
    record,
  }: {
    organizationId: string;
    record: TraceErasureRequestRecord;
  }): Promise<void> {
    if (record.status === "done" || !isErasureComplete(record)) return;
    await this.deps.commands.erasure.completeErasure.send({
      tenantId: organizationId,
      requestId: record.requestId,
      erasedTraceCount: record.traceCount,
    });
  }
}
