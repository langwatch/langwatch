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
  readonly #reported = new Set<string>();

  static create(): MemoryEvaluationBatchWindowRepository {
    return new MemoryEvaluationBatchWindowRepository();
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
    monitorIds,
    beforeMs,
    error,
    nowMs,
  }: {
    monitorIds: readonly string[];
    beforeMs: number;
    error: string;
    nowMs: number;
  }): Promise<void> {
    for (const [id, row] of this.#rows) {
      if (!monitorIds.includes(row.monitorId)) continue;
      if (row.status !== "running" || row.startedAtMs >= beforeMs) continue;
      this.#rows.set(id, { ...row, status: "failed", error, finishedAtMs: nowMs });
    }
  }

  async findUnreported({
    monitorIds,
    finishedSinceMs,
  }: {
    monitorIds: readonly string[];
    finishedSinceMs: number;
  }): Promise<BatchWindowRecord[]> {
    return [...this.#rows.entries()]
      .filter(([id, row]) => {
        if (!monitorIds.includes(row.monitorId) || this.#reported.has(id)) return false;
        return row.finishedAtMs !== null && row.finishedAtMs >= finishedSinceMs;
      })
      .map(([, row]) => row)
      .toSorted((left, right) => left.periodEndMs - right.periodEndMs);
  }

  async markReported(key: BatchWindowKey & { nowMs: number }): Promise<void> {
    if (this.#rows.has(keyOf(key))) this.#reported.add(keyOf(key));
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
