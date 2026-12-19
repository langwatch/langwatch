import { SECRET_SHAPED_TEXT_RE2 } from "@langwatch/evaluation-contract";

import {
  SimulationStoredErrorRepository,
  type SimulationStoredErrorRow,
} from "../simulation-stored-error.repository.ts";

const SECRET_SHAPED = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

const isCandidate = (row: SimulationStoredErrorRow): boolean =>
  (row.error !== null && SECRET_SHAPED.test(row.error)) ||
  row.evaluationDetails.some(
    (details, index) => row.evaluationStatuses[index] === "error" && SECRET_SHAPED.test(details),
  );

/** Stored simulation run versions in memory; the latest version of a key is the highest. */
export class MemorySimulationStoredErrorRepository extends SimulationStoredErrorRepository {
  static create(): MemorySimulationStoredErrorRepository {
    return new MemorySimulationStoredErrorRepository();
  }

  private readonly versions: { tenantId: string; row: SimulationStoredErrorRow }[] = [];

  private constructor() {
    super();
  }

  /** Stores one version of a run, as the run fold would. */
  store({ tenantId, row }: { tenantId: string; row: SimulationStoredErrorRow }): void {
    this.versions.push({ tenantId, row });
  }

  /** The latest version of every run of a tenant, by key. */
  findLatest({ tenantId }: { tenantId: string }): SimulationStoredErrorRow[] {
    const latest = new Map<string, SimulationStoredErrorRow>();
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
  }): Promise<SimulationStoredErrorRow[]> {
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
    row: SimulationStoredErrorRow;
  }): Promise<void> {
    const current = this.findLatest({ tenantId }).find((latest) => latest.key === row.key);
    if (current?.version !== row.version) return;
    this.versions.push({ tenantId, row: { ...row, version: String(Number(row.version) + 1) } });
  }
}
