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

/**
 * A trace summary's insert is answered before ClickHouse flushes it, within 200 ms by default, so
 * ingest does not wait for the flush. The erase after a slow write waits for it instead.
 */
export const BUFFERED_INSERT_LANDS_WITHIN_MS = 2_000;

const logger = createLogger("langwatch:trace:erased-write");

/** Traces a slow write stored, which may have been deleted while it ran. */
type MaybeMarked = {
  tenantId: string;
  traceIds: readonly string[];
  forget: (erased: ReadonlySet<string>) => Promise<void>;
};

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
   * Runs `write` with the records of traces that still exist, or not at all. Erased traces' rows
   * from an earlier attempt go first, so a refused erase does not repeat the write of the others.
   * `forget` drops what the writer cached of erased records, before their rows are erased.
   */
  async write<Item>({
    tenantId,
    records,
    traceIdOf,
    write,
    forget = async () => undefined,
  }: {
    tenantId: string;
    records: readonly Item[];
    traceIdOf: (record: Item) => string;
    write: (kept: Item[]) => Promise<void>;
    forget?: (erased: Item[]) => Promise<void>;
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
      await forget(records.filter((record) => erased.has(traceIdOf(record))));
      await leftovers.eraseLeftovers({ tenantId, traceIds: [...erased] });
    }
    if (kept.length === 0) return;
    try {
      await write(kept);
    } finally {
      if (now() - checkedAt >= ERASED_RECHECK_AFTER_MS) {
        await this.eraseMarkedMeanwhile({
          tenantId,
          traceIds: [...new Set(kept.map(traceIdOf))],
          forget: (marked) => forget(kept.filter((record) => marked.has(traceIdOf(record)))),
        });
      }
    }
  }

  /** Tried again in place, so a check or erase refused once does not repeat a write that landed. */
  private async eraseMarkedMeanwhile(marked: MaybeMarked): Promise<void> {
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

  private async eraseIfMarked({ tenantId, traceIds, forget }: MaybeMarked): Promise<void> {
    const erased = await this.deps.erasures.confirmedErasedTraceIds({ tenantId, traceIds });
    if (erased.size === 0) return;
    logger.info({ tenantId, traceCount: erased.size }, "erasing a write its deletion overtook");
    await forget(erased);
    await this.deps.wait(BUFFERED_INSERT_LANDS_WITHIN_MS);
    await this.deps.storage.eraseTraces({ tenantId, traceIds: [...erased] });
  }
}
