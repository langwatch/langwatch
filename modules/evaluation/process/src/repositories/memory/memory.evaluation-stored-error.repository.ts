import {
  SECRET_SHAPED_TEXT_RE2,
  type StoredErrorPage,
  type StoredErrorRewrite,
  type StoredErrorRow,
} from "@langwatch/evaluation-contract";
import type { StoredErrorVersion } from "@langwatch/evaluation-contract/stored-error-leftovers";

import {
  EvaluationStoredErrorRepository,
  type EvaluationStoredErrorRow,
} from "../evaluation-stored-error.repository.ts";

const SECRET_SHAPED = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

/** Orders keys the way the cursor compares them, by code unit, never by locale. */
function byKey(left: { key: string }, right: { key: string }): number {
  if (left.key < right.key) return -1;
  return left.key > right.key ? 1 : 0;
}

const isCandidate = (row: EvaluationStoredErrorRow): boolean =>
  [row.error, row.errorDetails, row.lastAttemptError].some(
    (text) => text !== null && SECRET_SHAPED.test(text),
  ) ||
  (row.status === "error" && row.details !== null && SECRET_SHAPED.test(row.details));

/** Stored evaluation run versions in memory; the latest version of a key is the highest. */
export class MemoryEvaluationStoredErrorRepository extends EvaluationStoredErrorRepository {
  static create(): MemoryEvaluationStoredErrorRepository {
    return new MemoryEvaluationStoredErrorRepository();
  }

  private readonly versions: {
    tenantId: string;
    week: number;
    isPastRetention: boolean;
    row: EvaluationStoredErrorRow;
  }[] = [];

  private constructor() {
    super();
  }

  /** Stores one version of a run, as the run fold would, in the week it was scheduled. */
  store({
    tenantId,
    week = 202601,
    isPastRetention = false,
    row,
  }: {
    tenantId: string;
    week?: number;
    isPastRetention?: boolean;
    row: EvaluationStoredErrorRow;
  }): void {
    this.versions.push({ tenantId, week, isPastRetention, row });
  }

  /** The latest version of every run of a tenant, in one week or in all, by key. */
  findLatest({ tenantId, week }: { tenantId: string; week?: number }): EvaluationStoredErrorRow[] {
    const latest = new Map<string, EvaluationStoredErrorRow>();
    for (const entry of this.versions) {
      if (entry.tenantId !== tenantId || (week !== undefined && entry.week !== week)) continue;
      const known = latest.get(entry.row.key);
      if (known === undefined || Number(entry.row.version) >= Number(known.version)) {
        latest.set(entry.row.key, entry.row);
      }
    }
    return [...latest.values()].toSorted(byKey);
  }

  async findTenantsWithSecretShapedErrors({
    afterTenantId,
    limit,
  }: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]> {
    const tenants = new Set(
      this.versions
        .filter((entry) => entry.tenantId > afterTenantId && isCandidate(entry.row))
        .map((entry) => entry.tenantId),
    );
    return [...tenants].toSorted().slice(0, limit);
  }

  async findWeeks({
    tenantId,
    afterWeek,
  }: {
    tenantId: string;
    afterWeek: number;
  }): Promise<number[]> {
    const weeks = this.versions
      .filter((entry) => entry.tenantId === tenantId && entry.week > afterWeek)
      .map((entry) => entry.week);
    return [...new Set(weeks)].toSorted((left, right) => left - right);
  }

  async findRowsWithSecretShapedErrors({
    tenantId,
    week,
    afterKey,
    limit,
  }: {
    tenantId: string;
    week: number;
    afterKey: string;
    limit: number;
  }): Promise<StoredErrorPage<EvaluationStoredErrorRow>> {
    const keys = new Set(
      this.versions
        .filter((entry) => entry.tenantId === tenantId && entry.week === week)
        .filter((entry) => entry.row.key > afterKey)
        .filter((entry) => isCandidate(entry.row))
        .map((entry) => entry.row.key),
    );
    const rows = this.findLatest({ tenantId, week }).filter((row) => keys.has(row.key));
    const page = rows.slice(0, limit);
    return { rows: page, nextKey: rows.length > limit ? page.at(-1)!.key : null };
  }

  async rewriteErrorTexts({
    tenantId,
    week,
    row,
    signal,
  }: {
    tenantId: string;
    week: number;
    row: EvaluationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    signal.throwIfAborted();
    const current = this.findLatest({ tenantId, week }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return "replaced";
    const version = String(Number(row.version) + 1);
    const tied = this.versions.some(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.week !== week &&
        entry.row.key === row.key &&
        entry.row.version === version,
    );
    if (tied) return "kept";
    this.versions.push({ tenantId, week, isPastRetention: false, row: { ...row, version } });
    return "written";
  }

  async findVersions({
    tenantId,
    keys,
  }: {
    tenantId: string;
    keys: readonly string[];
  }): Promise<StoredErrorVersion[]> {
    return this.versions
      .filter((entry) => entry.tenantId === tenantId && keys.includes(entry.row.key))
      .map(({ week, isPastRetention, row: { key, version } }) => ({
        key,
        week,
        version,
        isPastRetention,
        isWeekEdge: false,
      }));
  }

  async findNewestRows({
    tenantId,
    week,
    keys,
  }: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<EvaluationStoredErrorRow[]> {
    return this.findLatest({ tenantId, week }).filter((row) => keys.includes(row.key));
  }

  async deleteExpiredRows({
    tenantId,
    week,
    keys,
  }: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<void> {
    const kept = this.versions.filter(
      (entry) =>
        entry.tenantId !== tenantId ||
        entry.week !== week ||
        !entry.isPastRetention ||
        !keys.includes(entry.row.key),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    const keys = new Set(rows.map((row) => row.key));
    const kept = this.versions.filter(
      (entry) => entry.tenantId !== tenantId || !keys.has(entry.row.key),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }
}
