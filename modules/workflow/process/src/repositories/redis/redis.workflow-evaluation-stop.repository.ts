import type { RedisConnection } from "@langwatch/redis-client";

import { evaluationStopKey } from "../../rules/workflow-evaluation-stop.rules.ts";
import {
  WorkflowEvaluationStopRepository,
  type WorkflowEvaluationRunRef,
} from "../workflow-evaluation-stop.repository.ts";

export type WorkflowEvaluationStopRedis = Pick<RedisConnection, "exists" | "set">;

/** Outlives any Studio evaluation, then cleans itself up. */
const STOP_TTL_SECONDS = 3600;

/** The stop flag in the process's Redis, one short-lived key per project and run. */
export class RedisWorkflowEvaluationStopRepository extends WorkflowEvaluationStopRepository {
  static create(input: {
    redis: WorkflowEvaluationStopRedis;
  }): RedisWorkflowEvaluationStopRepository {
    return new RedisWorkflowEvaluationStopRepository(input.redis);
  }

  private constructor(private readonly redis: WorkflowEvaluationStopRedis) {
    super();
  }

  async requestStop(run: WorkflowEvaluationRunRef): Promise<void> {
    await this.redis.set(evaluationStopKey(run), "1", "EX", STOP_TTL_SECONDS);
  }

  async isStopped(run: WorkflowEvaluationRunRef): Promise<boolean> {
    return (await this.redis.exists(evaluationStopKey(run))) > 0;
  }
}
