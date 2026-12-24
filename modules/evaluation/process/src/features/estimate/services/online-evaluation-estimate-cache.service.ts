import { createLogger } from "@langwatch/observability";

import type { OnlineEvaluationEstimateCacheRepository } from "../../../repositories/online-evaluation-estimate-cache.repository.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

/** How long a cache read or write may take before it counts as a miss. */
const CACHE_DEADLINE_MS = 250;

/** The estimate's cache, which never fails or holds up an estimate. */
export class OnlineEvaluationEstimateCacheService {
  static create(
    deps: Readonly<{ cache: OnlineEvaluationEstimateCacheRepository }>,
  ): OnlineEvaluationEstimateCacheService {
    return new OnlineEvaluationEstimateCacheService(deps.cache);
  }

  private constructor(private readonly cache: OnlineEvaluationEstimateCacheRepository) {}

  /** A cache that cannot be read in time is a miss: the estimate counts again, not fails. */
  async find(key: string): Promise<unknown> {
    try {
      return await withinDeadline(this.cache.find({ key }));
    } catch (error) {
      logger.warn({ error }, "Could not read the online evaluation estimate cache; counting again");
      return null;
    }
  }

  async save(input: { key: string; value: unknown; ttlSeconds: number }): Promise<void> {
    try {
      await withinDeadline(this.cache.save(input));
    } catch (error) {
      logger.warn({ error }, "Could not write the online evaluation estimate cache");
    }
  }
}

/** The operation's answer, or a rejection once the deadline passes. */
function withinDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("estimate cache did not answer in time")),
      CACHE_DEADLINE_MS,
    );
  });
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}
