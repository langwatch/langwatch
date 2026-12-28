import type {
  ScenarioBatchStopRepository,
  StoppedBatch,
} from "../scenario-batch-stop.repository.ts";

/** Stopped batches held in one process. */
export class MemoryScenarioBatchStopRepository implements ScenarioBatchStopRepository {
  readonly #stopped = new Set<string>();

  static create(): MemoryScenarioBatchStopRepository {
    return new MemoryScenarioBatchStopRepository();
  }

  private constructor() {}

  async markStopped({ projectId, batchRunId }: StoppedBatch): Promise<void> {
    this.#stopped.add(`${projectId}:${batchRunId}`);
  }

  async isStopped({ projectId, batchRunId }: StoppedBatch): Promise<boolean> {
    return this.#stopped.has(`${projectId}:${batchRunId}`);
  }
}
