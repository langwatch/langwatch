import {
  SECRET_SHAPED_TEXT_RE2,
  type StoredErrorPage,
  type StoredErrorRewrite,
  type StoredErrorRow,
} from "@langwatch/evaluation-contract";
import type { StoredErrorVersion } from "@langwatch/evaluation-contract/stored-error-leftovers";

import type { SimulationRunState } from "../../eventing/simulation-run-state.projection.ts";
import {
  SimulationStoredErrorRepository,
  type SimulationStoredErrorRow,
} from "../simulation-stored-error.repository.ts";
import type { MemorySimulationRunStateRepository } from "./memory.simulation-run-state.repository.ts";

/** The memory fold keeps one version per run and has no partitions: every run is in one week. */
const ONLY_WEEK = 1;

const SECRET_SHAPED = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

const isCandidate = (row: SimulationStoredErrorRow): boolean =>
  (row.error !== null && SECRET_SHAPED.test(row.error)) ||
  (row.reasoning !== null && SECRET_SHAPED.test(row.reasoning)) ||
  row.evaluationDetails.some(
    (details, index) => row.evaluationStatuses[index] === "error" && SECRET_SHAPED.test(details),
  );

/** Orders keys the way the cursor compares them, by code unit, never by locale. */
function byKey(left: SimulationStoredErrorRow, right: SimulationStoredErrorRow): number {
  if (left.key < right.key) return -1;
  return left.key > right.key ? 1 : 0;
}

const rowOf = (run: SimulationRunState): SimulationStoredErrorRow => ({
  key: run.aggregateId,
  // The run's traces and each message's, as the ClickHouse read unions them.
  traceIds: [
    ...new Set([...run.data.TraceIds, ...run.data.Messages.map((message) => message.TraceId)]),
  ].filter((traceId) => traceId !== ""),
  status: run.data.Status,
  version: String(run.data.UpdatedAt),
  error: run.data.Error,
  reasoning: run.data.Reasoning,
  evaluationStatuses: run.data.Evaluations.map((evaluation) => evaluation.status),
  evaluationDetails: run.data.Evaluations.map((evaluation) => evaluation.details ?? ""),
});

/** The stored-error view of the memory run fold, which the run processing writes into. */
export class MemorySimulationStoredErrorRepository extends SimulationStoredErrorRepository {
  static create({
    runs,
  }: {
    runs: MemorySimulationRunStateRepository<SimulationRunState>;
  }): MemorySimulationStoredErrorRepository {
    return new MemorySimulationStoredErrorRepository(runs);
  }

  private constructor(
    private readonly runs: MemorySimulationRunStateRepository<SimulationRunState>,
  ) {
    super();
  }

  private findRuns({ tenantId }: { tenantId: string }): SimulationRunState[] {
    return this.runs.findForTenants({ tenantIds: [tenantId] });
  }

  async findTenantsWithSecretShapedErrors({
    afterTenantId,
    limit,
  }: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]> {
    const tenants = new Set(
      this.runs
        .findAll()
        .filter((run) => String(run.tenantId) > afterTenantId && isCandidate(rowOf(run)))
        .map((run) => String(run.tenantId)),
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
    return afterWeek < ONLY_WEEK && this.findRuns({ tenantId }).length > 0 ? [ONLY_WEEK] : [];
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
  }): Promise<StoredErrorPage<SimulationStoredErrorRow>> {
    if (week !== ONLY_WEEK) return { rows: [], nextKey: null };
    const rows = this.findRuns({ tenantId })
      .map(rowOf)
      .filter((row) => row.key > afterKey && isCandidate(row))
      .toSorted(byKey);
    const page = rows.slice(0, limit);
    return { rows: page, nextKey: rows.length > limit ? page.at(-1)!.key : null };
  }

  async rewriteErrorTexts({
    tenantId,
    row,
    signal,
  }: {
    tenantId: string;
    week: number;
    row: SimulationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite> {
    signal.throwIfAborted();
    const run = this.findRuns({ tenantId }).find((stored) => stored.aggregateId === row.key);
    if (run === undefined || String(run.data.UpdatedAt) !== row.version) return "replaced";
    const data = {
      ...run.data,
      Error: row.error,
      Reasoning: row.reasoning,
      Evaluations: run.data.Evaluations.map((evaluation, index) =>
        evaluation.status === "error" && evaluation.details !== undefined
          ? { ...evaluation, details: row.evaluationDetails[index] }
          : evaluation,
      ),
      UpdatedAt: run.data.UpdatedAt + 1,
    };
    await this.runs.storeProjection({ ...run, data }, { tenantId: run.tenantId });
    return "written";
  }

  async findVersions({
    tenantId,
    keys,
  }: {
    tenantId: string;
    keys: readonly string[];
  }): Promise<StoredErrorVersion[]> {
    return this.findRuns({ tenantId })
      .map(rowOf)
      .filter(({ key }) => keys.includes(key))
      .map(({ key, version }) => ({
        key,
        week: ONLY_WEEK,
        version,
        isPastRetention: false,
        isWeekEdge: false,
      }));
  }

  async findNewestRows({
    tenantId,
    keys,
  }: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<SimulationStoredErrorRow[]> {
    return this.findRuns({ tenantId })
      .map(rowOf)
      .filter(({ key }) => keys.includes(key));
  }

  /** The memory fold holds no retention, so none of its runs is past one. */
  async deleteExpiredRows(): Promise<void> {}

  async eraseRows({ tenantId, rows }: { tenantId: string; rows: StoredErrorRow[] }): Promise<void> {
    this.runs.forgetRuns({ tenantId, aggregateIds: rows.map((row) => row.key) });
  }
}
