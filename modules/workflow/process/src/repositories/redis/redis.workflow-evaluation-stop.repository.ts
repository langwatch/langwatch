import {
  WorkflowEvaluationStopRepository,
  type WorkflowEvaluationRunRef,
} from "../workflow-evaluation-stop.repository.ts";

/** The two Redis calls the store makes. */
export type WorkflowEvaluationStopRedis = {
  exists(key: string): Promise<number>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
};

const STOP_KEY_PREFIX = "workflow_evaluation_stop:";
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
    await this.redis.set(keyOf(run), "1", "EX", STOP_TTL_SECONDS);
  }

  async isStopped(run: WorkflowEvaluationRunRef): Promise<boolean> {
    return (await this.redis.exists(keyOf(run))) > 0;
  }
}

function keyOf(run: WorkflowEvaluationRunRef): string {
  return `${STOP_KEY_PREFIX}${run.projectId}:${run.runId}`;
}
