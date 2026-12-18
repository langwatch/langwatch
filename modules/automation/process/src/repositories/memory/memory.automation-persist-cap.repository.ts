import { createLogger, type Logger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import { derivePersistCapDay } from "../../rules/persist-cap.rules.ts";
import {
  AutomationPersistCapRepository,
  type PersistCapSlotCount,
  type PersistCapSlotRef,
  type PersistCapTriggerCount,
} from "../automation-persist-cap.repository.ts";

/** A counter outlives its UTC day by an hour, as the Redis keys do. */
const EXPIRE_MS = 90_000_000;

/** Bound the claims; evicting the oldest may conservatively double-count a retry. */
const MAX_CLAIMS = 50_000;

/** Claims evicted per overflow, so eviction is amortised rather than per call. */
const CLAIM_EVICTION_BATCH = 1_000;

/** Time-gate the O(n) expiry sweep so a long outage does not add a scan to every dispatch. */
const SWEEP_INTERVAL_MS = 60_000;

type Counter = { count: number; expiresAt: number };

/** A claim: until when it holds, and the count its dispatch was admitted at. */
type Claim = { expiresAt: number; count: number };

/** The counter in this process only: the memory tier, and the Redis tier's degraded fallback. */
export class MemoryAutomationPersistCapRepository extends AutomationPersistCapRepository {
  /**
   * `admission` answers a duplicate claim with the count it was first admitted at (the notify
   * ceiling's rule); without it a duplicate reads today's live count, as the persist ceiling does.
   */
  static create(
    input: { logger?: Pick<Logger, "warn">; admission?: boolean } = {},
  ): MemoryAutomationPersistCapRepository {
    return new MemoryAutomationPersistCapRepository(
      input.logger ?? createLogger("langwatch:automations:persist-cap"),
      input.admission ?? false,
    );
  }

  readonly #counters = new Map<string, Counter>();
  readonly #claims = new Map<string, Claim>();
  readonly #logger: Pick<Logger, "warn">;
  readonly #admission: boolean;
  #lastSweepAt = 0;

  private constructor(logger: Pick<Logger, "warn">, admission: boolean) {
    super();
    this.#logger = logger;
    this.#admission = admission;
  }

  async consumeSlot(slot: PersistCapSlotRef): Promise<PersistCapSlotCount> {
    const nowMs = slot.now.epochMilliseconds;
    this.#sweep(nowMs);
    const key = counterKey(slot);
    const claimKey = `${slot.projectId}\u0000${slot.triggerId}\u0000${slot.dedupKey}`;

    const claim = this.#claims.get(claimKey);
    if (claim !== undefined && claim.expiresAt > nowMs) {
      const count = this.#admission ? claim.count : this.#liveCount(key, nowMs);
      return { outcome: "counted", count };
    }

    const count = this.#increment(key, nowMs);
    this.#rememberClaim(claimKey, { expiresAt: nowMs + EXPIRE_MS, count });
    return { outcome: "counted", count };
  }

  #increment(key: string, nowMs: number): number {
    const existing = this.#counters.get(key);
    if (!existing || existing.expiresAt <= nowMs) {
      this.#counters.set(key, { count: 1, expiresAt: nowMs + EXPIRE_MS });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }

  async findCounts(input: {
    projectId: string;
    triggerIds: readonly string[];
    now: Instant;
  }): Promise<PersistCapTriggerCount[]> {
    return input.triggerIds.map((triggerId) => ({
      triggerId,
      count: this.#liveCount(
        counterKey({ projectId: input.projectId, triggerId, now: input.now }),
        input.now.epochMilliseconds,
      ),
    }));
  }

  #liveCount(key: string, nowMs: number): number {
    const counter = this.#counters.get(key);
    return counter && counter.expiresAt > nowMs ? counter.count : 0;
  }

  #rememberClaim(claimKey: string, claim: Claim): void {
    if (this.#claims.size >= MAX_CLAIMS) {
      // Map iteration is insertion order, so the head is the oldest claim.
      let dropped = 0;
      for (const key of this.#claims.keys()) {
        this.#claims.delete(key);
        if (++dropped >= CLAIM_EVICTION_BATCH) break;
      }
      this.#logger.warn(
        { dropped, size: this.#claims.size },
        "In-memory automation cap claims hit their ceiling — evicted the " +
          "oldest claims; retries of those dispatches may double-count",
      );
    }
    this.#claims.set(claimKey, claim);
  }

  #sweep(nowMs: number): void {
    if (nowMs - this.#lastSweepAt < SWEEP_INTERVAL_MS) return;
    this.#lastSweepAt = nowMs;
    for (const [key, counter] of this.#counters) {
      if (counter.expiresAt <= nowMs) this.#counters.delete(key);
    }
    for (const [key, claim] of this.#claims) {
      if (claim.expiresAt <= nowMs) this.#claims.delete(key);
    }
  }
}

function counterKey(input: { projectId: string; triggerId: string; now: Instant }): string {
  return `${input.projectId}\u0000${input.triggerId}\u0000${derivePersistCapDay(input.now)}`;
}
