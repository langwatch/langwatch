import type { BatchWindowStatus } from "../../rules/evaluation-batch.rules.ts";
import type {
  BatchLatestEnd,
  BatchWindowKey,
  BatchWindowRecord,
  EvaluationBatchWindowRepository,
} from "../evaluation-batch-window.repository.ts";

function keyOf({ projectId, monitorId, periodEndMs }: BatchWindowKey): string {
  return `${projectId}:${monitorId}:${periodEndMs}`;
}

/** The windows in memory, for tests. */
export class MemoryEvaluationBatchWindowRepository implements EvaluationBatchWindowRepository {
  readonly #rows = new Map<string, BatchWindowRecord>();

  static create(): MemoryEvaluationBatchWindowRepository {
    return new MemoryEvaluationBatchWindowRepository();
  }

  /** Every stored window, for assertions. */
  all(): BatchWindowRecord[] {
    return [...this.#rows.values()];
  }

  async findLatestEnds({
    monitorIds,
  }: {
    monitorIds: readonly string[];
  }): Promise<BatchLatestEnd[]> {
    const latest = new Map<string, number>();
    for (const row of this.#rows.values()) {
      if (!monitorIds.includes(row.monitorId)) continue;
      latest.set(row.monitorId, Math.max(latest.get(row.monitorId) ?? 0, row.periodEndMs));
    }
    return [...latest].map(([monitorId, periodEndMs]) => ({ monitorId, periodEndMs }));
  }

  async claim({
    periodStartMs,
    nowMs,
    ...key
  }: BatchWindowKey & { periodStartMs: number; nowMs: number }): Promise<boolean> {
    if (this.#rows.has(keyOf(key))) return false;
    this.#rows.set(keyOf(key), {
      ...key,
      periodStartMs,
      status: "running",
      matched: 0,
      sent: 0,
      error: null,
      startedAtMs: nowMs,
      finishedAtMs: null,
    });
    return true;
  }

  async finish({
    status,
    matched,
    sent,
    error,
    nowMs,
    ...key
  }: BatchWindowKey & {
    status: Exclude<BatchWindowStatus, "running">;
    matched: number;
    sent: number;
    error: string | null;
    nowMs: number;
  }): Promise<void> {
    const row = this.#rows.get(keyOf(key));
    if (!row) return;
    this.#rows.set(keyOf(key), { ...row, status, matched, sent, error, finishedAtMs: nowMs });
  }

  async release(key: BatchWindowKey): Promise<void> {
    if (this.#rows.get(keyOf(key))?.status === "running") this.#rows.delete(keyOf(key));
  }

  async failStale({
    projectId,
    monitorId,
    beforeMs,
    error,
    nowMs,
  }: {
    projectId: string;
    monitorId: string;
    beforeMs: number;
    error: string;
    nowMs: number;
  }): Promise<void> {
    for (const [id, row] of this.#rows) {
      if (row.projectId !== projectId || row.monitorId !== monitorId) continue;
      if (row.status !== "running" || row.startedAtMs >= beforeMs) continue;
      this.#rows.set(id, { ...row, status: "failed", error, finishedAtMs: nowMs });
    }
  }

  async findRecent({
    projectId,
    monitorId,
    limit,
  }: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<BatchWindowRecord[]> {
    return [...this.#rows.values()]
      .filter((row) => row.projectId === projectId && row.monitorId === monitorId)
      .toSorted((left, right) => right.periodEndMs - left.periodEndMs)
      .slice(0, limit);
  }
}
