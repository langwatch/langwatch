import { SECRET_SHAPED_TEXT_RE2, type StoredErrorRewrite } from "@langwatch/evaluation-contract";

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

  private readonly versions: { tenantId: string; row: EvaluationStoredErrorRow }[] = [];

  private constructor() {
    super();
  }

  /** Stores one version of a run, as the run fold would. */
  store({ tenantId, row }: { tenantId: string; row: EvaluationStoredErrorRow }): void {
    this.versions.push({ tenantId, row });
  }

  /** The latest version of every run of a tenant, by key. */
  findLatest({ tenantId }: { tenantId: string }): EvaluationStoredErrorRow[] {
    const latest = new Map<string, EvaluationStoredErrorRow>();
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
  }): Promise<EvaluationStoredErrorRow[]> {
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
    row: EvaluationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    signal.throwIfAborted();
    const current = this.findLatest({ tenantId }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return "replaced";
    this.versions.push({ tenantId, row: { ...row, version: String(Number(row.version) + 1) } });
    return "written";
  }

  async eraseRows({
    tenantId,
    rows,
  }: {
    tenantId: string;
    rows: EvaluationStoredErrorRow[];
  }): Promise<void> {
    const keys = new Set(rows.map((row) => row.key));
    const kept = this.versions.filter(
      (entry) => entry.tenantId !== tenantId || !keys.has(entry.row.key),
    );
    this.versions.splice(0, this.versions.length, ...kept);
  }
}
