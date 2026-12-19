import { SECRET_SHAPED_TEXT_RE2 } from "@langwatch/evaluation-contract";

import {
  ExperimentStoredErrorRepository,
  type ExperimentStoredErrorRow,
} from "../experiment-stored-error.repository.ts";

const SECRET_SHAPED = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

const isCandidate = (row: ExperimentStoredErrorRow): boolean =>
  (row.targetError !== null && SECRET_SHAPED.test(row.targetError)) ||
  (row.evaluationStatus === "error" &&
    row.evaluationDetails !== null &&
    SECRET_SHAPED.test(row.evaluationDetails));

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
    return [...latest.values()].toSorted((a, b) => a.key.localeCompare(b.key));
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
  }: {
    tenantId: string;
    row: ExperimentStoredErrorRow;
  }): Promise<void> {
    const current = this.findLatest({ tenantId }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return;
    this.versions.push({ tenantId, row: { ...row, version: String(Number(row.version) + 1) } });
  }
}
