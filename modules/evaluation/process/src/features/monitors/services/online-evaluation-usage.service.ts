import type { EvaluationRunTally, EvaluationUsageCount } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

import type {
  MonitorPerformanceRepository,
  OnlineRunTallyRow,
} from "../../../repositories/monitor-performance.repository.ts";
import { engineColumn } from "../../../rules/evaluation-result-columns.rules.ts";

/** Projects read at once: an install's daily report must not fill the ClickHouse queue. */
const PROJECTS_AT_ONCE = 5;

/** The name a run counts under when what it ran is the customer's own workflow. */
const OTHER_ENGINE = "other";

/**
 * How many online evaluations an install's judges ran, and how many failed or were skipped.
 * @see modules/ops/specs/usage-report-online-evaluations.feature
 */
export class OnlineEvaluationUsageService {
  static create(deps: {
    monitors: Pick<MonitorApi, "list">;
    repository: Pick<MonitorPerformanceRepository, "findOnlineRunTallies">;
  }): OnlineEvaluationUsageService {
    return new OnlineEvaluationUsageService(deps);
  }

  private constructor(
    private readonly deps: {
      monitors: Pick<MonitorApi, "list">;
      repository: Pick<MonitorPerformanceRepository, "findOnlineRunTallies">;
    },
  ) {}

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since: number;
  }): Promise<EvaluationUsageCount> {
    const asked = [...new Set(projectIds)];
    const rows: OnlineRunTallyRow[] = [];
    for (let start = 0; start < asked.length; start += PROJECTS_AT_ONCE) {
      const chunk = asked.slice(start, start + PROJECTS_AT_ONCE);
      const read = await Promise.all(
        chunk.map((projectId) => this.readProject({ projectId, since })),
      );
      rows.push(...read.flat());
    }
    return foldTallies(rows);
  }

  private async readProject({
    projectId,
    since,
  }: {
    projectId: string;
    since: number;
  }): Promise<OnlineRunTallyRow[]> {
    const monitors = await this.deps.monitors.list({ projectId });
    if (monitors.length === 0) return [];
    return this.deps.repository.findOnlineRunTallies({
      tenantId: projectId,
      evaluatorIds: monitors.map((monitor) => monitor.id),
      since,
    });
  }
}

function foldTallies(rows: readonly OnlineRunTallyRow[]): EvaluationUsageCount {
  const byEngine: Record<string, EvaluationRunTally> = {};
  let total: EvaluationRunTally = { runs: 0, errors: 0, skipped: 0 };
  for (const row of rows) {
    const engine = row.engine ?? engineColumn(row.evaluatorType).engine ?? OTHER_ENGINE;
    byEngine[engine] = plus(byEngine[engine], row);
    total = plus(total, row);
  }
  return { ...total, byEngine };
}

function plus(tally: EvaluationRunTally | undefined, row: EvaluationRunTally): EvaluationRunTally {
  return {
    runs: (tally?.runs ?? 0) + row.runs,
    errors: (tally?.errors ?? 0) + row.errors,
    skipped: (tally?.skipped ?? 0) + row.skipped,
  };
}
