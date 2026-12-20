import {
  SECRET_SHAPED_TEXT_RE2,
  type StoredErrorRewrite,
  type StoredErrorRow,
} from "@langwatch/evaluation-contract";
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

/** Stored experiment result versions in memory; the latest version of a key is the highest. */
export class MemoryExperimentStoredErrorRepository extends ExperimentStoredErrorRepository {
  static create(): MemoryExperimentStoredErrorRepository {
    return new MemoryExperimentStoredErrorRepository();
  }

  private readonly versions: { tenantId: string; row: ExperimentStoredErrorRow }[] = [];

  private constructor() {
    super();
  }

  /** Stores one version of a result row, as the result projection would. */
  store({ tenantId, row }: { tenantId: string; row: ExperimentStoredErrorRow }): void {
    this.versions.push({ tenantId, row });
  }

  /** The latest version of every result row of a tenant, by key. */
  findLatest({ tenantId }: { tenantId: string }): ExperimentStoredErrorRow[] {
    const latest = new Map<string, ExperimentStoredErrorRow>();
    for (const entry of this.versions) {
      if (entry.tenantId !== tenantId) continue;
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

  async findRowsWithSecretShapedErrors({
    tenantId,
    afterKey,
    limit,
  }: {
    tenantId: string;
    afterKey: string;
    limit: number;
  }): Promise<ExperimentStoredErrorRow[]> {
    const keys = new Set(
      this.versions
        .filter((entry) => entry.tenantId === tenantId && entry.row.key > afterKey)
        .filter((entry) => isCandidate(entry.row))
        .map((entry) => entry.row.key),
    );
    return this.findLatest({ tenantId })
      .filter((row) => keys.has(row.key))
      .slice(0, limit);
  }

  async rewriteErrorTexts({
    tenantId,
    row,
    signal,
  }: {
    tenantId: string;
    row: ExperimentStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    signal.throwIfAborted();
    const current = this.findLatest({ tenantId }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return "replaced";
    if (isWeeksLastMillisecond(Number(row.version))) return "kept";
    this.versions.push({ tenantId, row: { ...row, version: String(Number(row.version) + 1) } });
    return "written";
  }

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    const keys = new Set(rows.map((row) => row.key));
    const kept = this.versions.filter(
      (entry) => entry.tenantId !== tenantId || !keys.has(entry.row.key),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }
}
