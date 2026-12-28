import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EventSourcing } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { MetricApi } from "@langwatch/metric-contract";
import { metricProcessModule } from "@langwatch/metric-process";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TraceApi } from "@langwatch/trace-contract";

const NANOS_PER_MS = 1_000_000n;
const CUMULATIVE = 2;

/** The metric module installed over its memory tier, and a writer of one session's running cost. */
export async function installMetrics() {
  const memory = memoryStores();
  const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
  const runtime = await bootInstalledProcess({
    role: "worker",
    modules: [metricProcessModule],
    config: { metric: { processingShards: undefined } },
    stores: {
      tier: memory.tier,
      order: [...memory.order, "eventing"],
      read: (name: string) => (name === "eventing" ? eventing : memory.read(name)),
    },
    peers: [
      testPeer({
        token: DataPrivacyApi,
        instance: createApiFixture<DataPrivacyApi>({ dropMetricContent: async () => undefined, redactMetricAttributes: async () => {} }),
      }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          getResolvedForProject: async () => ({ traces: 30, scenarios: 30, experiments: 30 }),
        }),
      }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
    ],
  });
  const metrics = runtime.service(MetricApi);

  /** Records the running total at each instant and answers the series they belong to. */
  async function recordRunningCost({
    tenantId,
    sessionId,
    totals,
  }: {
    tenantId: string;
    sessionId: string;
    totals: readonly { atMs: number; costUsd: number }[];
  }): Promise<string> {
    const dataPoints = totals.map(({ atMs, costUsd }) => ({
      attributes: [{ key: "session.id", value: { stringValue: sessionId } }],
      timeUnixNano: String(BigInt(atMs) * NANOS_PER_MS),
      asDouble: costUsd,
    }));
    const sum = { aggregationTemporality: CUMULATIVE, isMonotonic: true, dataPoints };
    const { accepted } = await metrics.prepareMetricDataPoints({
      tenantId,
      organizationId: "organization-1",
      request: {
        resourceMetrics: [
          {
            scopeMetrics: [
              { scope: { name: "claude" }, metrics: [{ name: "claude_code.cost.usage", sum }] },
            ],
          },
        ],
      },
      piiRedactionLevel: "DISABLED",
    });
    const points = accepted.map(({ dataPoint }) => dataPoint);
    // One at a time: the memory queue runs a command and its projections in the same slots.
    for (const point of points) await metrics.recordCanonicalMetricDataPoints([point]);

    const [seriesId, ...others] = new Set(points.map((point) => point.seriesId));
    if (seriesId === undefined || others.length > 0) {
      throw new Error("the running cost must be recorded as one series");
    }
    return seriesId;
  }

  return { metrics, recordRunningCost, stop: () => runtime.stop() };
}
