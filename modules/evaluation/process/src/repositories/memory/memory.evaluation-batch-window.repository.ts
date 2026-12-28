import type { BatchWindowStatus } from "../../rules/evaluation-batch.rules.ts";
import {
  BATCH_WINDOWS_ENDING_LIMIT,
  type BatchLateCursor,
  type BatchLatestEnd,
  type BatchWindowClaim,
  type BatchWindowKey,
  type BatchWindowRecord,
  type BatchWindowUnit,
  type EvaluationBatchWindowRepository,
} from "../evaluation-batch-window.repository.ts";

function keyOf({ projectId, monitorId, periodEndMs }: BatchWindowKey): string {
  return `${projectId}:${monitorId}:${periodEndMs}`;
}

/** The windows in memory, for tests. */
export class MemoryEvaluationBatchWindowRepository implements EvaluationBatchWindowRepository {
  readonly #rows = new Map<string, BatchWindowRecord>();
  readonly #reported = new Set<string>();
  readonly #lateItems = new Map<string, ReadonlySet<string>>();

  static create(): MemoryEvaluationBatchWindowRepository {
    return new MemoryEvaluationBatchWindowRepository();
  }

  async findLatestEnds({
    monitorIds,
  }: {
    monitorIds: readonly string[];
  }): Promise<BatchLatestEnd[]> {
    const rows = [...this.#rows.values()]
      .filter((row) => monitorIds.includes(row.monitorId))
      .toSorted((a, b) => a.periodStartMs - b.periodStartMs || a.periodEndMs - b.periodEndMs);
    const latest = new Map<string, BatchLatestEnd>();
    for (const row of rows) {
      const known = latest.get(row.monitorId);
      latest.set(row.monitorId, {
        monitorId: row.monitorId,
        periodEndMs: Math.max(known?.periodEndMs ?? 0, row.periodEndMs),
        earliest: known?.earliest ?? row,
      });
    }
    return [...latest.values()].map(({ earliest, ...end }) => ({
      ...end,
      earliest: {
        periodStartMs: earliest.periodStartMs,
        periodEndMs: earliest.periodEndMs,
        status: earliest.status,
        error: earliest.error,
      },
    }));
  }

  async claim({
    periodStartMs,
    nowMs,
    byConversation,
    ...key
  }: BatchWindowClaim): Promise<boolean> {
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
      lateReadAtMs: nowMs,
      lateCursor: null,
      byConversation: byConversation ?? null,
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

  async reclaimCrashed({
    periodStartMs,
    nowMs,
    crashError,
    byConversation,
    ...key
  }: BatchWindowClaim & { crashError: string }): Promise<boolean> {
    const row = this.#rows.get(keyOf(key));
    const storedBefore = row?.status === "failed" && row.error === crashError;
    if (!row || (row.status !== "crashed" && !storedBefore)) return false;
    this.#reported.delete(keyOf(key));
    this.#lateItems.delete(keyOf(key));
    this.#rows.set(keyOf(key), {
      ...row,
      periodStartMs,
      status: "running",
      matched: 0,
      sent: 0,
      error: null,
      startedAtMs: nowMs,
      finishedAtMs: null,
      lateReadAtMs: nowMs,
      lateCursor: null,
      byConversation: byConversation ?? null,
    });
    return true;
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
      this.#rows.set(id, { ...row, status: "crashed", error, finishedAtMs: nowMs });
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

  async findEndingAfter({
    projectId,
    monitorId,
    afterMs,
  }: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<BatchWindowRecord[]> {
    return [...this.#rows.values()]
      .filter((row) => row.projectId === projectId && row.monitorId === monitorId)
      .filter((row) => row.periodEndMs > afterMs)
      .toSorted((left, right) => left.periodEndMs - right.periodEndMs)
      .slice(0, BATCH_WINDOWS_ENDING_LIMIT);
  }

  async markLateRead({
    projectId,
    monitorId,
    periodEndsMs,
    readAtMs,
  }: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
    readAtMs: number;
  }): Promise<void> {
    for (const periodEndMs of periodEndsMs) {
      const id = keyOf({ projectId, monitorId, periodEndMs });
      const row = this.#rows.get(id);
      if (row) this.#rows.set(id, { ...row, lateReadAtMs: readAtMs, lateCursor: null });
    }
  }

  async saveLateCursor({
    cursor,
    ...key
  }: BatchWindowKey & { cursor: BatchLateCursor }): Promise<void> {
    const row = this.#rows.get(keyOf(key));
    if (row) this.#rows.set(keyOf(key), { ...row, lateCursor: cursor });
  }

  async addLateItems({
    items,
    uncounted = [],
    byConversation,
    ...key
  }: BatchWindowKey & {
    items: readonly string[];
    uncounted?: readonly string[];
    byConversation: boolean;
  }): Promise<number> {
    const row = this.#rows.get(keyOf(key));
    if (!row || items.length + uncounted.length === 0) return 0;
    const held = new Set([...(this.#lateItems.get(keyOf(key)) ?? []), ...uncounted]);
    const all = new Set([...held, ...items]);
    const count = all.size - held.size;
    this.#lateItems.set(keyOf(key), all);
    this.#rows.set(keyOf(key), {
      ...row,
      matched: row.matched + count,
      sent: row.sent + count,
      byConversation: row.byConversation ?? byConversation,
    });
    return count;
  }

  async findLateItems(key: BatchWindowKey): Promise<string[]> {
    return [...(this.#lateItems.get(keyOf(key)) ?? [])];
  }

  async findEndsWithLateItems({
    projectId,
    monitorId,
    afterMs,
  }: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<number[]> {
    return [...this.#rows.entries()]
      .filter(([, row]) => row.projectId === projectId && row.monitorId === monitorId)
      .filter(([id, row]) => row.periodEndMs > afterMs && this.#lateItems.has(id))
      .map(([, row]) => row.periodEndMs)
      .toSorted((left, right) => left - right);
  }

  async findUnits({
    projectId,
    monitorIds,
    afterMs,
    untilMs,
  }: {
    projectId: string;
    monitorIds: readonly string[];
    afterMs: number;
    untilMs: number;
  }): Promise<BatchWindowUnit[]> {
    return [...this.#rows.values()]
      .filter((row) => row.projectId === projectId && monitorIds.includes(row.monitorId))
      .filter((row) => row.periodEndMs > afterMs && row.periodEndMs <= untilMs)
      .toSorted(
        (left, right) =>
          left.monitorId.localeCompare(right.monitorId) || left.periodEndMs - right.periodEndMs,
      )
      .map(({ monitorId, periodEndMs, byConversation }) => ({
        monitorId,
        periodEndMs,
        byConversation,
      }));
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
