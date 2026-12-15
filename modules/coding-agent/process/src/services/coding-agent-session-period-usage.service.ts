import type { CodingAgentSession } from "@langwatch/coding-agent-contract";
import type { MetricApi } from "@langwatch/metric-contract";

import type { CodingAgentSessionEventRepository } from "../repositories/coding-agent-session-event.repository.ts";
import type {
  SessionMetricSeriesRepository,
  SessionMetricTotal,
} from "../repositories/session-metric-series.repository.ts";
import {
  replaceMeasuredTotals,
  sessionTotalsOfIncreases,
} from "../rules/coding-agent-metric-facts.rules.ts";
import {
  emptySessionUsage,
  fillUsageFromMetrics,
  rowsMissingUsage,
  type SessionUsageTotals,
} from "../rules/coding-agent-session-usage.rules.ts";

/** What a session's cumulative metrics added inside a period. */
export type CodingAgentCumulativeMetrics = Pick<MetricApi, "findCumulativeIncreases">;

type Period = { fromMs: number; toMs: number };

/** A session's first metric can be stamped before the session's own start. */
const METRIC_BASELINE_PADDING_MS = 60 * 60 * 1000;

/** Private owner of what a page of sessions used inside one period. */
export class CodingAgentSessionPeriodUsageService {
  static create(options: {
    metricSeries: SessionMetricSeriesRepository;
    cumulativeMetrics: CodingAgentCumulativeMetrics;
    sessionEvents: CodingAgentSessionEventRepository;
  }): CodingAgentSessionPeriodUsageService {
    return new CodingAgentSessionPeriodUsageService(options);
  }

  private constructor(
    private readonly dependencies: {
      metricSeries: SessionMetricSeriesRepository;
      cumulativeMetrics: CodingAgentCumulativeMetrics;
      sessionEvents: CodingAgentSessionEventRepository;
    },
  ) {}

  /**
   * Each row's tokens and cost replaced by what it used inside `period`: a session kept open for
   * months otherwise shows its lifetime. A failed metrics read fails, because the rows would
   * otherwise show a zero that was never read.
   */
  async replaceWithPeriodUsage({
    rows,
    period,
  }: {
    rows: CodingAgentSession[];
    period: Period;
  }): Promise<CodingAgentSession[]> {
    if (rows.length === 0) return rows;
    const counted = await this.withModelCalls({ rows, period });
    const byTenant = new Map<string, CodingAgentSession[]>();
    for (const row of counted) {
      byTenant.set(row.tenantId, [...(byTenant.get(row.tenantId) ?? []), row]);
    }
    const filled = await Promise.all(
      [...byTenant].map(([tenantId, tenantRows]) =>
        this.withMetrics({ tenantId, rows: tenantRows, period }),
      ),
    );

    return filled.flat();
  }

  /**
   * Each row's lifetime tokens and cost, read from the same model calls a period sums, so no
   * period shows more than the whole life. Every field is the larger of the stored row and the
   * calls, which keeps a session older than its call log whole.
   */
  async withLifetimeUsage({
    rows,
    toMs,
  }: {
    rows: CodingAgentSession[];
    toMs: number;
  }): Promise<CodingAgentSession[]> {
    const startedAts = rows.map((row) => row.startedAtMs).filter((ms) => ms > 0);
    if (startedAts.length === 0) return rows;
    const lifetime = await this.withModelCalls({
      rows,
      period: { fromMs: Math.min(...startedAts) - METRIC_BASELINE_PADDING_MS, toMs },
    });

    return rows.map((row, index) => {
      const calls = lifetime[index] ?? row;
      return {
        ...row,
        costUsd: Math.max(row.costUsd, calls.costUsd),
        inputTokens: Math.max(row.inputTokens, calls.inputTokens),
        outputTokens: Math.max(row.outputTokens, calls.outputTokens),
        cacheReadTokens: Math.max(row.cacheReadTokens, calls.cacheReadTokens),
        cacheCreationTokens: Math.max(row.cacheCreationTokens, calls.cacheCreationTokens),
      };
    });
  }

  /** The rows' model calls inside the period, in one grouped read. */
  private async withModelCalls({
    rows,
    period,
  }: {
    rows: CodingAgentSession[];
    period: Period;
  }): Promise<CodingAgentSession[]> {
    const totals = await this.dependencies.sessionEvents.sumTokensByModelPerSession({
      tenantIds: [...new Set(rows.map((row) => row.tenantId))],
      sessionIds: [...new Set(rows.map((row) => row.sessionId))],
      fromMs: period.fromMs,
      toMs: period.toMs,
    });
    const bySession = new Map<string, SessionUsageTotals>();
    for (const total of totals) {
      const key = `${total.tenantId}:${total.sessionId}`;
      const usage = bySession.get(key) ?? emptySessionUsage();
      usage.costUsd += total.costUsd;
      usage.inputTokens += total.inputTokens;
      usage.outputTokens += total.outputTokens;
      usage.cacheReadTokens += total.cacheReadTokens;
      usage.cacheCreationTokens += total.cacheCreationTokens;
      bySession.set(key, usage);
    }

    return rows.map((row) => ({
      ...row,
      ...(bySession.get(`${row.tenantId}:${row.sessionId}`) ?? emptySessionUsage()),
    }));
  }

  private async withMetrics({
    tenantId,
    rows,
    period,
  }: {
    tenantId: string;
    rows: CodingAgentSession[];
    period: Period;
  }): Promise<CodingAgentSession[]> {
    const needy = rowsMissingUsage(rows);
    if (needy.length === 0) return rows;

    return fillUsageFromMetrics({
      rows,
      totals: await this.readMetricTotals({ tenantId, needy, period }),
    });
  }

  /** The sessions' metrics inside the period: delta points summed, cumulative series measured. */
  private async readMetricTotals({
    tenantId,
    needy,
    period,
  }: {
    tenantId: string;
    needy: CodingAgentSession[];
    period: Period;
  }): Promise<SessionMetricTotal[]> {
    const sessionIds = needy.map((row) => row.sessionId);
    const startedAts = needy.map((row) => row.startedAtMs).filter((ms) => ms > 0);
    const [stored, increases] = await Promise.all([
      this.dependencies.metricSeries.findTotalsBySessionIds({ tenantId, sessionIds, ...period }),
      this.dependencies.cumulativeMetrics.findCumulativeIncreases({
        tenantId,
        attributeValues: sessionIds,
        sinceMs: Math.min(period.fromMs, ...startedAts) - METRIC_BASELINE_PADDING_MS,
        ...period,
      }),
    ]);

    return replaceMeasuredTotals({ stored, measured: sessionTotalsOfIncreases(increases) });
  }
}
