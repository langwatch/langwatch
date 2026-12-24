import {
  type ContributeMetricFactsCommandData,
  deriveConversationKey,
  readDeclaredSessionKey,
  detectCodingAgent,
  isCodingAgentMetricName,
} from "@langwatch/coding-agent-contract";
import {
  type CanonicalMetricDataPoint,
  type CumulativeMetricIncrease,
  scalarsFromCanonicalAttributes,
} from "@langwatch/metric-contract";
import { createLogger } from "@langwatch/observability";

import type { SessionMetricTotal } from "../repositories/session-metric-series.repository.ts";

const logger = createLogger("langwatch:coding-agent:metric-facts");

type MetricAttributes = Record<string, string | number | boolean>;

/** A received point either contributes session facts or is no coding-agent session's. */
type MetricContribution =
  | { outcome: "contributes"; contribution: ContributeMetricFactsCommandData }
  | { outcome: "ignored" };

const IGNORED: MetricContribution = { outcome: "ignored" };

/** A received point's session contribution; converges CUMULATIVE by series or DELTA by point. */
export function liftMetricContribution(point: CanonicalMetricDataPoint): MetricContribution {
  if (!isCodingAgentMetricName(point.metricName)) return IGNORED;
  // Histograms and summaries carry no scalar total; the session vocabulary maps none of them.
  if (point.valueType === "none") return IGNORED;

  const attributes = parsePointAttributes(point.pointAttributesJson);
  if (attributes === null) return IGNORED;
  const resourceAttributes = parsePointAttributes(point.resourceAttributesJson);
  const sessionKey =
    readDeclaredSessionKey({ attributes, resourceAttributes }) ?? deriveConversationKey(attributes);
  if (sessionKey === null) return IGNORED;

  const intValue = point.valueInt !== null ? Number(point.valueInt) : null;
  const value = point.valueType === "double" ? point.valueDouble : intValue;
  if (value === null || !Number.isFinite(value)) return IGNORED;

  const serviceName = resourceAttributes?.["service.name"];
  const contribution: ContributeMetricFactsCommandData = {
    tenantId: point.tenantId,
    sessionId: sessionKey,
    sessionKeySource: "provider",
    agent: detectCodingAgent({
      recordName: point.metricName,
      scopeName: point.scopeName,
      // Only the resource's service.name separates Cowork from the Claude Code runtime it reuses.
      serviceName: typeof serviceName === "string" && serviceName.length > 0 ? serviceName : null,
    }),
    occurredAt: point.timeUnixMs,
    seriesId: point.aggregationTemporality === "delta" ? point.pointId : point.seriesId,
    metricName: point.metricName,
    unit: point.metricUnit || null,
    attributes: liftScalarAttributes(attributes),
    value,
    dataPointCount: 1,
    asOfUnixMs: point.timeUnixMs,
  };
  return { outcome: "contributes", contribution };
}

/** Each session's metric totals inside a period, read from what its cumulative series added. */
export function sessionTotalsOfIncreases(
  increases: readonly CumulativeMetricIncrease[],
): SessionMetricTotal[] {
  return increases.flatMap((series) => {
    const attributes = parsePointAttributes(series.pointAttributesJson);
    if (attributes === null) return [];
    const resourceAttributes = parsePointAttributes(series.resourceAttributesJson);
    const sessionId =
      readDeclaredSessionKey({ attributes, resourceAttributes }) ??
      deriveConversationKey(attributes);
    if (sessionId === null) return [];
    return [
      {
        sessionId,
        metricName: series.metricName,
        bucket: String(attributes.type ?? ""),
        total: series.increase,
      },
    ];
  });
}

/**
 * A cumulative series' stored value is its running total, so wherever a bucket was measured over
 * the period that measure replaces the stored one. Delta buckets keep their stored sum.
 */
export function replaceMeasuredTotals({
  stored,
  measured,
}: {
  stored: readonly SessionMetricTotal[];
  measured: readonly SessionMetricTotal[];
}): SessionMetricTotal[] {
  const keyOf = (total: SessionMetricTotal) =>
    JSON.stringify([total.sessionId, total.metricName, total.bucket]);
  const replaced = new Set(measured.map(keyOf));
  return [...stored.filter((total) => !replaced.has(keyOf(total))), ...measured];
}

/** Keep the series' identity attributes; anything structured stays behind. */
function liftScalarAttributes(attributes: MetricAttributes): MetricAttributes {
  const lifted: MetricAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value !== "string" || value.length > 0) {
      lifted[key] = value;
    }
  }
  return lifted;
}

/** The canonical KeyValue array build-point writes, flattened back to scalars. */
function parsePointAttributes(json: string): MetricAttributes | null {
  if (!json) return null;
  try {
    return scalarsFromCanonicalAttributes(JSON.parse(json));
  } catch (error) {
    // Written by our own preparation, so unreachable; one point must never poison the queue.
    logger.warn({ error }, "unparseable metric point attributes; skipping");
    return null;
  }
}
