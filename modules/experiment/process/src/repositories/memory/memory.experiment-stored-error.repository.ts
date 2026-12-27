import {
  SECRET_SHAPED_TEXT_RE2,
  type StoredErrorPage,
  type StoredErrorRewrite,
  type StoredErrorRow,
} from "@langwatch/evaluation-contract";
import type { StoredErrorVersion } from "@langwatch/evaluation-contract/stored-error-leftovers";
import { Temporal } from "@langwatch/time";

import {
  ExperimentStoredErrorRepository,
  type ExperimentStoredErrorRow,
} from "../experiment-stored-error.repository.ts";

const SECRET_SHAPED = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

/** Orders keys the way the cursor compares them, by code unit, never by locale. */
function byKey(left: { key: string }, right: { key: string }): number {
  if (left.key < right.key) return -1;
  return left.key > right.key ? 1 : 0;
}

const isCandidate = (row: ExperimentStoredErrorRow): boolean =>
  (row.targetError !== null && SECRET_SHAPED.test(row.targetError)) ||
  (row.evaluationStatus === "error" &&
    row.evaluationDetails !== null &&
    SECRET_SHAPED.test(row.evaluationDetails));

const DAY_MS = 86_400_000;

/** A week starts on Sunday, UTC, as ClickHouse's `toYearWeek` partitions results. */
const isWeeksLastMillisecond = (version: number): boolean =>
  (version + 1) % DAY_MS === 0 &&
  Temporal.Instant.fromEpochMilliseconds(version + 1).toZonedDateTimeISO("UTC").dayOfWeek === 7;

/** Sunday-started weeks counted from the epoch's own, week 1: a result's follows its version. */
const weekOf = (row: ExperimentStoredErrorRow): number =>
  Math.floor((Number(row.version) - 3 * DAY_MS) / (7 * DAY_MS)) + 2;

/** Stored experiment result versions in memory; the latest version of a key is the highest. */
export class MemoryExperimentStoredErrorRepository extends ExperimentStoredErrorRepository {
  static create(): MemoryExperimentStoredErrorRepository {
    return new MemoryExperimentStoredErrorRepository();
  }

  private readonly versions: {
    tenantId: string;
    week: number;
    isPastRetention: boolean;
    row: ExperimentStoredErrorRow;
  }[] = [];

  private constructor() {
    super();
  }

  /** Stores one version of a result row, as the result projection would. */
  store({
    tenantId,
    isPastRetention = false,
    row,
  }: {
    tenantId: string;
    isPastRetention?: boolean;
    row: ExperimentStoredErrorRow;
  }): void {
    this.versions.push({ tenantId, week: weekOf(row), isPastRetention, row });
  }

  /** The latest version of every result row of a tenant, in one week or in all, by key. */
  findLatest({ tenantId, week }: { tenantId: string; week?: number }): ExperimentStoredErrorRow[] {
    const latest = new Map<string, ExperimentStoredErrorRow>();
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
  }): Promise<StoredErrorPage<ExperimentStoredErrorRow>> {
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
    row: ExperimentStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    signal.throwIfAborted();
    const current = this.findLatest({ tenantId, week }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return "replaced";
    if (isWeeksLastMillisecond(Number(row.version))) return "kept";
    if (this.isPastRetention({ tenantId, week, row })) return "kept";
    const version = String(Number(row.version) + 1);
    this.versions.push({ tenantId, week, isPastRetention: false, row: { ...row, version } });
    return "written";
  }

  /** A copy of an expired version is past its retention too, so ClickHouse keeps the one read. */
  private isPastRetention({
    tenantId,
    week,
    row,
  }: {
    tenantId: string;
    week: number;
    row: ExperimentStoredErrorRow;
  }): boolean {
    return this.versions.some(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.week === week &&
        entry.row.key === row.key &&
        entry.row.version === row.version &&
        entry.isPastRetention,
    );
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
        isWeekEdge: isWeeksLastMillisecond(Number(version)),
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
  }): Promise<ExperimentStoredErrorRow[]> {
    return this.findLatest({ tenantId, week }).filter((row) => keys.includes(row.key));
  }

  async deleteExpiredRows({
    tenantId,
    week,
    versions,
  }: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
  }): Promise<void> {
    const kept = this.versions.filter(
      (entry) =>
        entry.tenantId !== tenantId ||
        entry.week !== week ||
        !entry.isPastRetention ||
        !versions.some(
          ({ key, version }) => key === entry.row.key && version === entry.row.version,
        ),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    const isErased = ({ key, traceIds }: StoredErrorRow): boolean =>
      rows.some((row) => row.key === key && row.traceIds.some((id) => traceIds.includes(id)));
    const kept = this.versions.filter(
      (entry) => entry.tenantId !== tenantId || !isErased(entry.row),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }
}
