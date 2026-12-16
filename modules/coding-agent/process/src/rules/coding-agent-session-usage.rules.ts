import {
  type CodingAgentSession,
  normalizeMetricName,
  normalizeTokenType,
} from "@langwatch/coding-agent-contract";

import type { SessionMetricTotal } from "../repositories/session-metric-series.repository.ts";

/** A session's tokens and cost. */
export type SessionUsageTotals = Pick<
  CodingAgentSession,
  "costUsd" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens"
>;

/** A session's tokens and cost before any model call is counted. */
export function emptySessionUsage(): SessionUsageTotals {
  return {
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  };
}

/** The rows whose model calls left a cost or tokens for the metrics to fill. */
export function rowsMissingUsage(rows: readonly CodingAgentSession[]): CodingAgentSession[] {
  return rows.filter((row) => row.costUsd === 0 || row.inputTokens + row.outputTokens === 0);
}

/** Overlays metric totals on each row's zero fields. */
export function fillUsageFromMetrics({
  rows,
  totals,
}: {
  rows: readonly CodingAgentSession[];
  totals: readonly SessionMetricTotal[];
}): CodingAgentSession[] {
  const bySession = new Map<string, SessionMetricTotal[]>();
  for (const total of totals) {
    const sessionTotals = bySession.get(total.sessionId) ?? [];
    sessionTotals.push(total);
    bySession.set(total.sessionId, sessionTotals);
  }

  return rows.map((row) => {
    const sessionTotals = bySession.get(row.sessionId);
    if (sessionTotals === undefined) {
      return row;
    }

    const filled = foldTokenAndCostTotals(sessionTotals);

    return {
      ...row,
      costUsd: row.costUsd || filled.costUsd,
      inputTokens: row.inputTokens || filled.inputTokens,
      outputTokens: row.outputTokens || filled.outputTokens,
      cacheReadTokens: row.cacheReadTokens || filled.cacheReadTokens,
      cacheCreationTokens: row.cacheCreationTokens || filled.cacheCreationTokens,
    };
  });
}

function foldTokenAndCostTotals(totals: readonly SessionMetricTotal[]): SessionUsageTotals {
  const folded = emptySessionUsage();
  for (const total of totals) {
    const metric = normalizeMetricName(total.metricName);
    if (metric === "cost_usage") {
      folded.costUsd += total.total;
      continue;
    }

    if (metric !== "token_usage") {
      continue;
    }

    switch (normalizeTokenType(total.bucket)) {
      case "input":
        folded.inputTokens += total.total;
        break;
      case "output":
        folded.outputTokens += total.total;
        break;
      case "cache_read":
        folded.cacheReadTokens += total.total;
        break;
      case "cache_creation":
        folded.cacheCreationTokens += total.total;
        break;
    }
  }

  return folded;
}
