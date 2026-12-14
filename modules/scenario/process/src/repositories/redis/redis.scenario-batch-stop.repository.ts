import type { RedisConnection } from "@langwatch/redis-client";

import type {
  ScenarioBatchStopRepository,
  StoppedBatch,
} from "../scenario-batch-stop.repository.ts";

const BATCH_STOP_KEY_PREFIX = "scenario_batch_stopped:v1:";
/** Outlives the longest capped batch still sending runs, so its last run is still refused. */
const BATCH_STOP_TTL_SECONDS = 7 * 24 * 60 * 60;

function keyOf({ projectId, batchRunId }: StoppedBatch): string {
  return `${BATCH_STOP_KEY_PREFIX}${projectId}:${batchRunId}`;
}

/** Stopped batches across the fleet in Redis: one key each, read by every replica at queueing. */
export class RedisScenarioBatchStopRepository implements ScenarioBatchStopRepository {
  static create(connection: RedisConnection): RedisScenarioBatchStopRepository {
    return new RedisScenarioBatchStopRepository(connection);
  }

  private constructor(private readonly connection: RedisConnection) {}

  async markStopped(batch: StoppedBatch): Promise<void> {
    await this.connection.set(keyOf(batch), "1", "EX", BATCH_STOP_TTL_SECONDS);
  }

  async isStopped(batch: StoppedBatch): Promise<boolean> {
    return (await this.connection.exists(keyOf(batch))) > 0;
  }
}
