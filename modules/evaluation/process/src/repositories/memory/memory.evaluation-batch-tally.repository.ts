import type {
  BatchTally,
  EvaluationBatchTallyRepository,
} from "../evaluation-batch-tally.repository.ts";
import type { BatchWindowKey } from "../evaluation-batch-window.repository.ts";

type MutableTally = { judged: number; capped: number; skipped: number; failed: number };

function keyOf({ projectId, monitorId, periodEndMs }: BatchWindowKey): string {
  return `${projectId}:${monitorId}:${periodEndMs}`;
}

/** The tally in memory, for tests; nothing expires. */
export class MemoryEvaluationBatchTallyRepository implements EvaluationBatchTallyRepository {
  readonly #tallies = new Map<string, MutableTally>();
  readonly #outcomes = new Map<string, keyof BatchTally>();

  static create(): MemoryEvaluationBatchTallyRepository {
    return new MemoryEvaluationBatchTallyRepository();
  }

  async increment({
    evaluationId,
    outcome,
    ...key
  }: BatchWindowKey & {
    evaluationId: string;
    outcome: keyof BatchTally;
    ttlMs: number;
  }): Promise<void> {
    const id = `${keyOf(key)}:${evaluationId}`;
    const previous = this.#outcomes.get(id);
    if (previous === outcome) return;
    this.#outcomes.set(id, outcome);
    const tally = this.#tallies.get(keyOf(key)) ?? { judged: 0, capped: 0, skipped: 0, failed: 0 };
    if (previous) tally[previous] -= 1;
    tally[outcome] += 1;
    this.#tallies.set(keyOf(key), tally);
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
    return periodEndsMs.map(
      (periodEndMs) => this.#tallies.get(keyOf({ projectId, monitorId, periodEndMs })) ?? null,
    );
  }
}
