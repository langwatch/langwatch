/**
 * Wakes waiting /changes long-polls when their organization's feed moves: one scan per process
 * reads which organizations got a new revision, so a waiting poll rereads its feed only then. A
 * hint is never the answer; the waiter still reads its own feed, so a missed hint costs latency.
 */
import type { GatewayChangeWait } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type {
  GatewayChangeEventsRepository,
  GatewayChangeHead,
} from "../repositories/gateway-change-event.repository.ts";

const logger = createLogger("langwatch:gateway:change-feed-watch");

/** How often the shared scan runs while any long-poll waits. */
export const CHANGE_SCAN_INTERVAL_MS = 1_000;
/** Revisions behind the newest seen that each scan reads again, for commits that land late. */
export const LATE_COMMIT_WINDOW = 256n;
/** Most rows one scan reads; above the window, so a scan always moves forward. */
const SCAN_PAGE = 1_000;

type Waiter = { after: bigint; wake: (wait: GatewayChangeWait) => void };
type ScanReads = Pick<GatewayChangeEventsRepository, "latestRevision" | "headsAfter">;

export class GatewayChangeFeedWatchService {
  static create({
    changes,
    intervalMs = CHANGE_SCAN_INTERVAL_MS,
  }: {
    changes: ScanReads;
    intervalMs?: number;
  }): GatewayChangeFeedWatchService {
    return new GatewayChangeFeedWatchService(changes, intervalMs);
  }

  #high: bigint | null = null;
  readonly #seen = new Set<bigint>();
  readonly #heads = new Map<string, bigint>();
  readonly #waiters = new Map<string, Set<Waiter>>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #scanning = false;

  private constructor(
    private readonly changes: ScanReads,
    private readonly intervalMs: number,
  ) {}

  /** Ends once the organization's scanned head passes `after`, at once if it already has. */
  waitForChange({
    organizationId,
    after,
    deadline,
  }: {
    organizationId: string;
    after: bigint;
    deadline: Instant;
  }): Promise<GatewayChangeWait> {
    const head = this.#heads.get(organizationId);
    if (head !== undefined && head > after) return Promise.resolve({ outcome: "moved", head });
    const remainingMs = deadline.epochMilliseconds - nowInstant().epochMilliseconds;
    if (remainingMs <= 0) return Promise.resolve({ outcome: "timed_out" });

    return new Promise((resolve) => {
      const waiters = this.#waiters.get(organizationId) ?? new Set<Waiter>();
      this.#waiters.set(organizationId, waiters);
      const timeout = setTimeout(() => waiter.wake({ outcome: "timed_out" }), remainingMs);
      timeout.unref?.();
      const waiter: Waiter = {
        after,
        wake: (wait) => {
          clearTimeout(timeout);
          waiters.delete(waiter);
          if (waiters.size === 0 && this.#waiters.get(organizationId) === waiters) {
            this.#waiters.delete(organizationId);
          }
          resolve(wait);
        },
      };
      waiters.add(waiter);
      this.#schedule();
    });
  }

  #schedule(): void {
    if (this.#timer !== undefined || this.#scanning) return;
    if (this.#waiters.size === 0) {
      // Idle: the next scan rebases on the feed's head rather than paging through the gap.
      this.#high = null;
      this.#seen.clear();
      return;
    }
    this.#timer = setTimeout(() => void this.#scan(), this.intervalMs);
    this.#timer.unref?.();
  }

  async #scan(): Promise<void> {
    this.#timer = undefined;
    this.#scanning = true;
    try {
      this.#high ??= await this.changes.latestRevision();
      const floor = this.#high > LATE_COMMIT_WINDOW ? this.#high - LATE_COMMIT_WINDOW : 0n;
      const moved = this.#absorb(await this.changes.headsAfter({ after: floor, limit: SCAN_PAGE }));
      wakeMoved({ moved, heads: this.#heads, waiters: this.#waiters });
    } catch (error) {
      // Waiters still answer at their deadline, and the next poll reads the feed itself.
      logger.warn({ error }, "gateway change feed scan failed");
    } finally {
      this.#scanning = false;
      this.#schedule();
    }
  }

  /** Records the rows not seen yet and answers which organizations they moved. */
  #absorb(rows: GatewayChangeHead[]): Set<string> {
    const moved = new Set<string>();
    for (const { organizationId, revision } of rows) {
      if (this.#seen.has(revision)) continue;
      this.#seen.add(revision);
      if (this.#high === null || revision > this.#high) this.#high = revision;
      const head = this.#heads.get(organizationId);
      if (head === undefined || revision > head) this.#heads.set(organizationId, revision);
      moved.add(organizationId);
    }
    const floor = (this.#high ?? 0n) - LATE_COMMIT_WINDOW;
    for (const revision of this.#seen) {
      if (revision <= floor) this.#seen.delete(revision);
    }
    return moved;
  }
}

/** Wakes each waiter of a moved organization whose revision its head has passed. */
function wakeMoved({
  moved,
  heads,
  waiters,
}: {
  moved: Set<string>;
  heads: Map<string, bigint>;
  waiters: Map<string, Set<Waiter>>;
}): void {
  for (const organizationId of moved) {
    const head = heads.get(organizationId);
    if (head === undefined) continue;
    for (const waiter of waiters.get(organizationId) ?? []) {
      if (head > waiter.after) waiter.wake({ outcome: "moved", head });
    }
  }
}
