import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";

import type { RetentionRewriteLeaseRepository } from "../repositories/retention-rewrite-lease.repository.ts";
import type { RetroactiveRetentionRepository } from "../repositories/retroactive-retention.repository.ts";

/**
 * Unfinished retention rewrites one table may have before the next change waits. ClickHouse slows
 * a table with hundreds and works best under 100; the rest is left to deletions and other updates.
 */
export const MAX_UNFINISHED_REWRITES_PER_TABLE = 30;
/** Outlasts the slowest start of one change, so a crashed worker holds the others up this long. */
const LEASE_MS = 300_000;

type Options = Readonly<{
  retroactive: Pick<RetroactiveRetentionRepository, "getProjectTarget" | "countUnfinishedRewrites">;
  lease: RetentionRewriteLeaseRepository;
  maxUnfinished?: number;
  logger?: Pick<Logger, "warn">;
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
  readonly #logger: Pick<Logger, "warn">;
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
    rewrite,
  }: {
    projectId: string;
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
        throw new StoredRetentionRewriteDeferredError(
          `${unfinished} are unfinished on one table, of at most ${this.#maxUnfinished}`,
        );
      }
      return await rewrite();
    } finally {
      await this.#release({ holder });
    }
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
