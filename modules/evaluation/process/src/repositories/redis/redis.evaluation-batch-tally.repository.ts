import type { RedisConnection } from "@langwatch/redis-client";

import { BATCH_ITEM_DEDUP_TTL_MS } from "../../rules/evaluation-batch.rules.ts";
import type {
  BatchTally,
  EvaluationBatchTallyRepository,
} from "../evaluation-batch-tally.repository.ts";
import type { BatchWindowKey } from "../evaluation-batch-window.repository.ts";

const KEY_PREFIX = "evaluation:batch_tally:";

/** The braces are a Redis Cluster hash tag: a window's counts and outcomes share a slot. */
function tallyKey({ projectId, monitorId, periodEndMs }: BatchWindowKey): string {
  return `${KEY_PREFIX}{${projectId}:${monitorId}:${periodEndMs}}`;
}

/** Moves an item's count to its latest outcome; an outcome already counted is left as it is. */
const INCREMENT_SCRIPT = `
local previous = redis.call('HGET', KEYS[2], ARGV[1])
if previous ~= ARGV[2] then
  if previous then redis.call('HINCRBY', KEYS[1], previous, -1) end
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
  redis.call('HINCRBY', KEYS[1], ARGV[2], 1)
end
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[4]))
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]))
return 1
`;

function countOf(value: string | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

/** A hash of counts per window, and a short-lived hash of the outcome each item was counted as. */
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
    await this.redis.eval(
      INCREMENT_SCRIPT,
      2,
      counts,
      `${counts}:outcomes`,
      evaluationId,
      outcome,
      String(ttlMs),
      String(BATCH_ITEM_DEDUP_TTL_MS),
    );
  }

  async findTallies({
    projectId,
    monitorId,
    periodEndsMs,
  }: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
  }): Promise<(BatchTally | null)[]> {
    return Promise.all(
      periodEndsMs.map(async (periodEndMs) => {
        const stored = await this.redis.hgetall(tallyKey({ projectId, monitorId, periodEndMs }));
        if (Object.keys(stored).length === 0) return null;
        return {
          judged: countOf(stored.judged),
          capped: countOf(stored.capped),
          skipped: countOf(stored.skipped),
          failed: countOf(stored.failed),
        };
      }),
    );
  }
}
