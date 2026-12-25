import type {
  BackfillKey,
  BackfillPlan,
  BackfillRecord,
  EvaluationBackfillRepository,
} from "../evaluation-backfill.repository.ts";

/** The backfills in memory, for tests. */
export class MemoryEvaluationBackfillRepository implements EvaluationBackfillRepository {
  readonly #rows: BackfillRecord[] = [];

  static create(): MemoryEvaluationBackfillRepository {
    return new MemoryEvaluationBackfillRepository();
  }

  async create(plan: BackfillPlan): Promise<boolean> {
    const isTaken = this.#rows.some(
      (row) => row.monitorId === plan.monitorId && row.status === "running",
    );
    if (isTaken) return false;
    this.#rows.push({
      ...plan,
      status: "running",
      stopReason: null,
      stopDetail: null,
      cursor: null,
      readAll: false,
      checked: 0,
      matched: 0,
      alreadyJudged: 0,
      sent: 0,
      judged: 0,
      skipped: 0,
      failed: 0,
      errorStreak: 0,
      spentUsd: 0,
      progressedAtMs: plan.createdAtMs,
      finishedAtMs: null,
    });
    return true;
  }

  async find(key: BackfillKey): Promise<BackfillRecord[]> {
    return this.#rows.filter((row) => row.id === key.id && row.projectId === key.projectId);
  }

  async findLatest(input: { projectId: string; monitorId: string }): Promise<BackfillRecord[]> {
    return this.#rows
      .filter((row) => row.projectId === input.projectId && row.monitorId === input.monitorId)
      .toSorted((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 1);
  }

  async findRunning({ limit }: { limit: number }): Promise<BackfillKey[]> {
    return this.#rows
      .filter((row) => row.status === "running")
      .toSorted((a, b) => a.createdAtMs - b.createdAtMs)
      .slice(0, limit)
      .map(({ projectId, id }) => ({ projectId, id }));
  }

  async advance({
    cursor,
    readAll,
    page,
    nowMs,
    ...key
  }: Parameters<EvaluationBackfillRepository["advance"]>[0]): Promise<void> {
    this.#change(key, (row) =>
      row.status === "running"
        ? {
            ...row,
            cursor,
            readAll,
            checked: row.checked + page.checked,
            matched: row.matched + page.matched,
            alreadyJudged: row.alreadyJudged + page.alreadyJudged,
            sent: row.sent + page.sent,
            progressedAtMs: nowMs,
          }
        : row,
    );
  }

  async settle({
    outcome,
    costUsd,
    nowMs,
    ...key
  }: Parameters<EvaluationBackfillRepository["settle"]>[0]): Promise<BackfillRecord[]> {
    this.#change(key, (row) => ({
      ...row,
      [outcome]: row[outcome] + 1,
      errorStreak: outcome === "failed" ? row.errorStreak + 1 : 0,
      spentUsd: row.spentUsd + costUsd,
      progressedAtMs: nowMs,
    }));
    return this.find(key);
  }

  async addSpend({
    costUsd,
    nowMs,
    ...key
  }: Parameters<EvaluationBackfillRepository["addSpend"]>[0]): Promise<void> {
    this.#change(key, (row) => ({
      ...row,
      spentUsd: row.spentUsd + costUsd,
      progressedAtMs: nowMs,
    }));
  }

  async end({
    status,
    reason,
    detail,
    stopsDone = false,
    nowMs,
    ...key
  }: Parameters<EvaluationBackfillRepository["end"]>[0]): Promise<boolean> {
    let isEnded = false;
    this.#change(key, (row) => {
      if (row.status !== "running" && !(stopsDone && row.status === "done")) return row;
      isEnded = true;
      return {
        ...row,
        status,
        stopReason: reason,
        stopDetail: detail ?? null,
        finishedAtMs: nowMs,
      };
    });
    return isEnded;
  }

  #change({ projectId, id }: BackfillKey, next: (row: BackfillRecord) => BackfillRecord): void {
    const at = this.#rows.findIndex((row) => row.id === id && row.projectId === projectId);
    const row = this.#rows[at];
    if (row) this.#rows[at] = next(row);
  }
}
