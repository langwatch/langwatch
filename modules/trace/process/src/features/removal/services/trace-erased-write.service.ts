import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { TRACE_ERASURE_OWNER_DELAY_MS } from "@langwatch/trace-contract";

import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import { NO_ERASURES_TTL_MS, TraceErasedIngestService } from "./trace-erased-ingest.service.ts";

/** A write done within this time of its check landed before the delete of any mark it missed. */
export const ERASED_RECHECK_AFTER_MS = TRACE_ERASURE_OWNER_DELAY_MS - NO_ERASURES_TTL_MS;

const logger = createLogger("langwatch:trace:erased-write");

/**
 * Keeps an erased trace erased (ADR-217 §9): work queued or retried from before the deletion
 * writes none of its rows. A write slow enough to land after the delete is checked again and
 * erased. A failed check throws, so the queue retries the write.
 */
export class TraceErasedWriteService {
  private constructor(
    private readonly deps: {
      erasures: TraceErasedIngestService;
      storage: TraceErasureStorageRepository;
      now: () => number;
    },
  ) {}

  static create({
    removals,
    storage,
    now = () => nowInstant().epochMilliseconds,
  }: {
    removals: TraceRemovalRepository;
    storage: TraceErasureStorageRepository;
    now?: () => number;
  }): TraceErasedWriteService {
    return new TraceErasedWriteService({
      erasures: TraceErasedIngestService.create({ removals, now }),
      storage,
      now,
    });
  }

  /** Runs `write` with the records of traces that still exist, or not at all. */
  async write<Item>({
    tenantId,
    records,
    traceIdOf,
    write,
  }: {
    tenantId: string;
    records: readonly Item[];
    traceIdOf: (record: Item) => string;
    write: (kept: Item[]) => Promise<void>;
  }): Promise<void> {
    const { erasures, now } = this.deps;
    const checkedAt = now();
    const traceIds = [...new Set(records.map(traceIdOf))];
    const erased = await erasures.knownErasedTraceIds({ tenantId, traceIds });
    const kept = records.filter((record) => !erased.has(traceIdOf(record)));
    if (kept.length < records.length) {
      logger.info(
        { tenantId, droppedCount: records.length - kept.length },
        "dropped late writes of erased traces",
      );
    }
    if (kept.length === 0) return;
    try {
      await write(kept);
    } finally {
      if (now() - checkedAt >= ERASED_RECHECK_AFTER_MS) {
        await this.eraseMarkedMeanwhile({ tenantId, traceIds: [...new Set(kept.map(traceIdOf))] });
      }
    }
  }

  private async eraseMarkedMeanwhile({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const erased = await this.deps.erasures.confirmedErasedTraceIds({ tenantId, traceIds });
    if (erased.size === 0) return;
    logger.info({ tenantId, traceCount: erased.size }, "erasing a write its deletion overtook");
    await this.deps.storage.eraseTraces({ tenantId, traceIds: [...erased] });
  }
}
