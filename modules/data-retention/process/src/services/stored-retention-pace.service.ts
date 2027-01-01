import type { RetentionCategory } from "@langwatch/data-retention-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";

import type { RetentionRewriteLeaseRepository } from "../repositories/retention-rewrite-lease.repository.ts";
import type { RetroactiveRetentionRepository } from "../repositories/retroactive-retention.repository.ts";

/**
 * Unfinished retention rewrites one table may have before the next change waits. ClickHouse slows
 * a table with hundreds and works best under 100; the rest is left to deletions and other updates.
 */
export const MAX_UNFINISHED_REWRITES_PER_TABLE = 30;
/**
 * How long a crashed worker holds the others up. A change can still be starting when it runs out:
 * then a second one starts beside it, and a table can pass the limit by one.
 */
const LEASE_MS = 300_000;
/** Bounds the record of what was logged; past it a change still waiting is logged again. */
const MAX_LOGGED_CHANGES = 10_000;

type Options = Readonly<{
  retroactive: Pick<RetroactiveRetentionRepository, "getProjectTarget" | "countUnfinishedRewrites">;
  lease: RetentionRewriteLeaseRepository;
  maxUnfinished?: number;
  logger?: Pick<Logger, "info" | "warn">;
}>;

/** The change was not started and has to be asked again later. No stored row was touched. */
export class StoredRetentionRewriteDeferredError extends Error {
  /** Only another change's start is in the way, which is over in seconds. */
  readonly startsSoon: boolean;

  constructor(
    reason: string,
    { startsSoon = false, ...options }: ErrorOptions & { startsSoon?: boolean } = {},
  ) {
    super(`The stored retention rewrite waits: ${reason}`, options);
    this.name = "StoredRetentionRewriteDeferredError";
    this.startsSoon = startsSoon;
  }
}

/**
 * Keeps the rewrites every project shares the ClickHouse servers with under a limit. Changes start
 * one at a time, so each one's count sees the last. Spec: specs/retention-rewrite-pace.feature
 */
export class StoredRetentionPaceService {
  readonly #logged = new Set<string>();
  readonly #logger: Pick<Logger, "info" | "warn">;
  readonly #maxUnfinished: number;

  static create(options: Options): StoredRetentionPaceService {
    return new StoredRetentionPaceService(options);
  }

  private constructor(private readonly options: Options) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:rewrite-pace");
    this.#maxUnfinished = options.maxUnfinished ?? MAX_UNFINISHED_REWRITES_PER_TABLE;
  }

  /**
   * Runs `rewrite` when the project's server has room, else throws
   * {@link StoredRetentionRewriteDeferredError}. A server of the organization's own is not paced.
   */
  async run<Result>({
    projectId,
    category,
    rewrite,
  }: {
    projectId: string;
    category: RetentionCategory;
    rewrite: () => Promise<Result>;
  }): Promise<Result> {
    const target = await this.options.retroactive.getProjectTarget({ projectId });
    if (target.organizationId !== undefined) return rewrite();

    const holder = generate("rewritelease").toString();
    if (!(await this.#acquire({ holder }))) {
      throw new StoredRetentionRewriteDeferredError("another project's is starting", {
        startsSoon: true,
      });
    }
    try {
      const unfinished = await this.#countUnfinished();
      if (unfinished >= this.#maxUnfinished) {
        this.#sayWaits({ projectId, category, unfinished });
        throw new StoredRetentionRewriteDeferredError(
          `${unfinished} are unfinished on one table, of at most ${this.#maxUnfinished}`,
        );
      }
      const result = await rewrite();
      this.#logged.delete(`${projectId}/${category}`);
      return result;
    } finally {
      await this.#release({ holder });
    }
  }

  /** The first time this process sees the change without room, however often it is asked again. */
  #sayWaits({
    projectId,
    category,
    unfinished,
  }: {
    projectId: string;
    category: RetentionCategory;
    unfinished: number;
  }): void {
    const key = `${projectId}/${category}`;
    if (this.#logged.has(key)) return;
    if (this.#logged.size >= MAX_LOGGED_CHANGES) this.#logged.clear();
    this.#logged.add(key);
    this.#logger.info(
      { projectId, category, unfinished, maxUnfinished: this.#maxUnfinished },
      "Stored retention rewrite waits for room on the shared ClickHouse servers",
    );
  }

  async #acquire({ holder }: { holder: string }): Promise<boolean> {
    try {
      return await this.options.lease.acquire({ holder, ttlMs: LEASE_MS });
    } catch (error) {
      this.#logger.warn({ error }, "Stored retention rewrites wait: the lease cannot be read");
      throw new StoredRetentionRewriteDeferredError("the lease cannot be read", { cause: error });
    }
  }

  async #countUnfinished(): Promise<number> {
    try {
      return await this.options.retroactive.countUnfinishedRewrites({});
    } catch (error) {
      this.#logger.warn(
        { error },
        "Stored retention rewrites wait: the unfinished ones cannot be counted",
      );
      throw new StoredRetentionRewriteDeferredError("the unfinished ones cannot be counted", {
        cause: error,
      });
    }
  }

  /** The rewrite's outcome stands whatever happens here: an unreleased lease runs out by itself. */
  async #release({ holder }: { holder: string }): Promise<void> {
    await this.options.lease.release({ holder }).catch((error: unknown) => {
      this.#logger.warn({ error }, "The stored retention rewrite lease was not released");
    });
  }
}
