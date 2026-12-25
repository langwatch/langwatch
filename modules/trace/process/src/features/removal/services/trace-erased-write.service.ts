import { setTimeout as wait } from "node:timers/promises";

import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { TRACE_ERASURE_OWNER_DELAY_MS } from "@langwatch/trace-contract";

import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import { NO_ERASURES_TTL_MS, TraceErasedIngestService } from "./trace-erased-ingest.service.ts";
import { TraceErasedLeftoverService } from "./trace-erased-leftover.service.ts";

/** A write done within this time of its check landed before the delete of any mark it missed. */
export const ERASED_RECHECK_AFTER_MS = TRACE_ERASURE_OWNER_DELAY_MS - NO_ERASURES_TTL_MS;

/** Tries of the check and erase after a slow write, before the write itself is retried. */
export const ERASED_CLEANUP_ATTEMPTS = 3;
const CLEANUP_RETRY_WAIT_MS = 1_000;

const logger = createLogger("langwatch:trace:erased-write");

/**
 * Keeps an erased trace erased (ADR-217 §9): work queued or retried from before the deletion
 * writes none of its rows, and what an earlier attempt of it stored is erased. A write slow enough
 * to land after the delete is checked again. A failed check or erase throws, to be retried.
 */
export class TraceErasedWriteService {
  private constructor(
    private readonly deps: {
      erasures: TraceErasedIngestService;
      leftovers: TraceErasedLeftoverService;
      storage: TraceErasureStorageRepository;
      now: () => number;
      wait: (ms: number) => Promise<void>;
    },
  ) {}

  static create({
    removals,
    storage,
    now = () => nowInstant().epochMilliseconds,
    wait: waitFor = (ms) => wait(ms),
  }: {
    removals: TraceRemovalRepository;
    storage: TraceErasureStorageRepository;
    now?: () => number;
    wait?: (ms: number) => Promise<void>;
  }): TraceErasedWriteService {
    return new TraceErasedWriteService({
      erasures: TraceErasedIngestService.create({ removals, now }),
      leftovers: TraceErasedLeftoverService.create({ storage }),
      storage,
      now,
      wait: waitFor,
    });
  }

  /**
   * Runs `write` with the records of traces that still exist, or not at all. The erased traces'
   * leftovers go first: an attempt before this one may have stored rows and failed or stopped
   * before its own check, and a refused erase must not repeat the write of the others.
   */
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
    const { erasures, leftovers, now } = this.deps;
    const checkedAt = now();
    const traceIds = [...new Set(records.map(traceIdOf))];
    const erased = await erasures.knownErasedTraceIds({ tenantId, traceIds });
    const kept = records.filter((record) => !erased.has(traceIdOf(record)));
    if (kept.length < records.length) {
      logger.info(
        { tenantId, droppedCount: records.length - kept.length },
        "dropped late writes of erased traces",
      );
      await leftovers.eraseLeftovers({ tenantId, traceIds: [...erased] });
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

  /** Tried again in place, so a check or erase refused once does not repeat a write that landed. */
  private async eraseMarkedMeanwhile(marked: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    for (let attempt = 1; attempt < ERASED_CLEANUP_ATTEMPTS; attempt += 1) {
      try {
        return await this.eraseIfMarked(marked);
      } catch (error) {
        logger.warn({ error, tenantId: marked.tenantId, attempt }, "erasing a late write failed");
        await this.deps.wait(CLEANUP_RETRY_WAIT_MS * attempt);
      }
    }
    await this.eraseIfMarked(marked);
  }

  private async eraseIfMarked({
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
