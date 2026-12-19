import type { RedisConnection } from "@langwatch/redis-client";

import { BATCH_ITEM_DEDUP_TTL_MS } from "../../rules/evaluation-batch.rules.ts";
import type {
  BatchTally,
  EvaluationBatchTallyRepository,
} from "../evaluation-batch-tally.repository.ts";
import type { BatchWindowKey } from "../evaluation-batch-window.repository.ts";

const KEY_PREFIX = "evaluation:batch_tally:";

function tallyKey({ projectId, monitorId, periodEndMs }: BatchWindowKey): string {
  return `${KEY_PREFIX}${projectId}:${monitorId}:${periodEndMs}`;
}

function countOf(value: string | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** A hash of counts per window, and a short-lived set of the runs it counted. */
export class RedisEvaluationBatchTallyRepository implements EvaluationBatchTallyRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluationBatchTallyRepository {
    return new RedisEvaluationBatchTallyRepository(redis);
  }

  async increment({
    evaluationId,
    outcome,
    ttlMs,
    ...key
  }: BatchWindowKey & {
    evaluationId: string;
    outcome: keyof BatchTally;
    ttlMs: number;
  }): Promise<void> {
    const counts = tallyKey(key);
    const counted = `${counts}:counted`;
    const added = await this.redis.sadd(counted, evaluationId);
    await this.redis.pexpire(counted, BATCH_ITEM_DEDUP_TTL_MS);
    if (added === 0) return;
    await this.redis.hincrby(counts, outcome, 1);
    await this.redis.pexpire(counts, ttlMs);
  }

  async findTallies({
    projectId,
    monitorId,
    periodEndsMs,
  }: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
  }): Promise<BatchTally[]> {
    return Promise.all(
      periodEndsMs.map(async (periodEndMs) => {
        const stored = await this.redis.hgetall(tallyKey({ projectId, monitorId, periodEndMs }));
        return {
          judged: countOf(stored.judged),
          capped: countOf(stored.capped),
          failed: countOf(stored.failed),
        };
      }),
    );
  }
}
