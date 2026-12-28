/** Staff investigation counts of online evaluator runs; ids, counts, codes and times only. */
import {
  EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS,
  EVALUATOR_PROJECT_USAGE_MAX_PROJECTS,
  EVALUATOR_TYPE_USAGE_MAX_TYPES,
  evaluatorOutcomeCountQuerySchema,
  evaluatorProjectUsageQuerySchema,
  evaluatorTypeUsageQuerySchema,
  type EvaluatorOutcomeCount,
  type EvaluatorOutcomeCountQuery,
  type EvaluatorProjectUsageList,
  type EvaluatorProjectUsageQuery,
  type EvaluatorTypeUsage,
  type EvaluatorTypeUsageQuery,
  type EvaluatorVersionCoverageCount,
  type ProjectLastEvaluation,
} from "@langwatch/evaluation-contract";

import {
  EvaluatorOutcomeReadOverLimitError,
  type EvaluatorOutcomeRow,
  type MonitorPerformanceRepository,
} from "../../../repositories/monitor-performance.repository.ts";

/** Rows (evaluator by error code) one project's read returns at most. */
const OUTCOME_ROWS_PER_PROJECT = 2000;

/** Projects one statement reads at most; the old cap on a whole count. */
const OUTCOME_PROJECTS_PER_STATEMENT = 50;

export class EvaluatorOutcomeService {
  static create(options: { repository: MonitorPerformanceRepository }): EvaluatorOutcomeService {
    return new EvaluatorOutcomeService(options.repository);
  }

  private constructor(private readonly repository: MonitorPerformanceRepository) {}

  /** One set statement per 50 projects, one after another; projects in the order given,
   *  evaluators sorted by id within each project. */
  async countEvaluatorOutcomes(
    input: EvaluatorOutcomeCountQuery,
  ): Promise<EvaluatorOutcomeCount[]> {
    const query = evaluatorOutcomeCountQuerySchema.parse(input);
    if (query.until <= query.since) return [];
    const projectIds = [...new Set(query.projectIds)];
    const counts: EvaluatorOutcomeCount[] = [];
    for (let start = 0; start < projectIds.length; start += OUTCOME_PROJECTS_PER_STATEMENT) {
      const chunk = projectIds.slice(start, start + OUTCOME_PROJECTS_PER_STATEMENT);
      const rows = await this.readOutcomeRows({
        tenantIds: chunk,
        since: query.since,
        until: query.until,
      });
      const rowsByProject = new Map<string, EvaluatorOutcomeRow[]>();
      for (const row of rows) {
        const projectRows = rowsByProject.get(row.tenantId) ?? [];
        projectRows.push(row);
        rowsByProject.set(row.tenantId, projectRows);
      }
      for (const projectId of chunk) {
        counts.push(...foldOutcomeRows({ projectId, rows: rowsByProject.get(projectId) ?? [] }));
      }
    }
    return counts;
  }

  /** The newest run of each project; the projects are one organization's, 50 to a statement. */
  async findLastEvaluations(input: EvaluatorOutcomeCountQuery): Promise<ProjectLastEvaluation[]> {
    const { projectIds, since, until } = evaluatorOutcomeCountQuerySchema.parse(input);
    if (until <= since) return [];
    const asked = [...new Set(projectIds)];
    const found: ProjectLastEvaluation[] = [];
    for (let start = 0; start < asked.length; start += OUTCOME_PROJECTS_PER_STATEMENT) {
      const tenantIds = asked.slice(start, start + OUTCOME_PROJECTS_PER_STATEMENT);
      const rows = await this.repository.findLastRunRows({ tenantIds, since, until });
      found.push(
        ...rows.map(({ tenantId, lastRunAt }) => ({
          projectId: tenantId,
          lastEvaluationAt: lastRunAt,
        })),
      );
    }
    return found;
  }

  /** A set stopped at its limit is read again as two halves, in turn, down to one project
   *  (one project is today's read, so this never fails where that answers). */
  private async readOutcomeRows({
    tenantIds,
    since,
    until,
  }: {
    tenantIds: string[];
    since: number;
    until: number;
  }): Promise<EvaluatorOutcomeRow[]> {
    try {
      return await this.repository.findOutcomeRows({
        tenantIds,
        since,
        until,
        limitPerTenant: OUTCOME_ROWS_PER_PROJECT,
      });
    } catch (error) {
      if (!(error instanceof EvaluatorOutcomeReadOverLimitError) || tenantIds.length < 2) {
        throw error;
      }
      const half = Math.ceil(tenantIds.length / 2);
      const first = await this.readOutcomeRows({
        tenantIds: tenantIds.slice(0, half),
        since,
        until,
      });
      const second = await this.readOutcomeRows({ tenantIds: tenantIds.slice(half), since, until });
      return [...first, ...second];
    }
  }

  /** One read over every tenant; each type's error codes busiest first. */
  async countEvaluatorUsageByType(input: EvaluatorTypeUsageQuery): Promise<EvaluatorTypeUsage[]> {
    const query = evaluatorTypeUsageQuerySchema.parse(input);
    if (query.until <= query.since) return [];
    const rows = await this.repository.findTypeUsageRows({
      since: query.since,
      until: query.until,
      limit: EVALUATOR_TYPE_USAGE_MAX_TYPES,
    });
    return rows.map((row) => ({
      evaluatorType: row.evaluatorType,
      projects: row.projects,
      runs: row.runs,
      errors: row.errors,
      skipped: row.skipped,
      errorsByCode: Object.entries(row.errorsByCode)
        .map(([code, count]) => ({ code, count }))
        .toSorted((left, right) => right.count - left.count || left.code.localeCompare(right.code)),
    }));
  }

  /** One read over every tenant: every type's runs with and without a version, busiest first. */
  async countEvaluatorVersionCoverage(
    input: EvaluatorTypeUsageQuery,
  ): Promise<EvaluatorVersionCoverageCount> {
    const query = evaluatorTypeUsageQuerySchema.parse(input);
    if (query.until <= query.since) return { types: [], unreadServers: 0 };
    const read = await this.repository.findTypeVersionRows({
      since: query.since,
      until: query.until,
    });
    return {
      types: read.rows.map(({ versionedRuns, ...row }) => ({
        ...row,
        versionedRuns,
        unversionedRuns: row.runs - versionedRuns,
      })),
      unreadServers: read.unreadServers,
    };
  }

  /** One read over every tenant for one evaluator type, busiest project first, up to the cap. */
  async countEvaluatorRunsByProject(
    input: EvaluatorProjectUsageQuery,
  ): Promise<EvaluatorProjectUsageList> {
    const query = evaluatorProjectUsageQuerySchema.parse(input);
    if (query.until <= query.since) return { projects: [], truncated: false };
    // One row past the cap says more projects ran than the answer holds.
    const rows = await this.repository.findTypeProjectRows({
      evaluatorType: query.evaluatorType,
      since: query.since,
      until: query.until,
      limit: EVALUATOR_PROJECT_USAGE_MAX_PROJECTS + 1,
      evaluatorsPerRow: EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS,
    });
    return {
      projects: rows
        .slice(0, EVALUATOR_PROJECT_USAGE_MAX_PROJECTS)
        .map(({ tenantId, ...row }) => ({ projectId: tenantId, ...row })),
      truncated: rows.length > EVALUATOR_PROJECT_USAGE_MAX_PROJECTS,
    };
  }
}

function foldOutcomeRows({
  projectId,
  rows,
}: {
  projectId: string;
  rows: EvaluatorOutcomeRow[];
}): EvaluatorOutcomeCount[] {
  const byEvaluator = new Map<string, EvaluatorOutcomeCount>();
  for (const row of rows) {
    const count = byEvaluator.get(row.evaluatorId) ?? {
      projectId,
      evaluatorId: row.evaluatorId,
      evaluatorType: row.evaluatorType,
      runs: 0,
      errors: 0,
      skipped: 0,
      errorsByCode: [],
      lastErrorAt: null,
    };
    count.runs += row.runs;
    count.errors += row.errors;
    count.skipped += row.skipped;
    if (row.errorCode !== "" && row.errors > 0) {
      count.errorsByCode.push({ code: row.errorCode, count: row.errors });
    }
    if (row.lastErrorAt !== null) {
      count.lastErrorAt = Math.max(count.lastErrorAt ?? 0, row.lastErrorAt);
    }
    byEvaluator.set(row.evaluatorId, count);
  }
  return [...byEvaluator.values()]
    .map((count) => ({
      ...count,
      errorsByCode: count.errorsByCode.toSorted(
        (left, right) => right.count - left.count || left.code.localeCompare(right.code),
      ),
    }))
    .toSorted((left, right) => left.evaluatorId.localeCompare(right.evaluatorId));
}
