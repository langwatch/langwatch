import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { MetricApi } from "@langwatch/metric-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { metricProcessModule } from "../../metric.module.ts";

const GAUGE_REQUEST = {
  resourceMetrics: [
    {
      scopeMetrics: [
        {
          scope: { name: "scope" },
          metrics: [
            {
              name: "gauge",
              gauge: { dataPoints: [{ timeUnixNano: "1700000000000000000", asDouble: 1.5 }] },
            },
          ],
        },
      ],
    },
  ],
};

function process(redactMetricAttributes: DataPrivacyApi["redactMetricAttributes"]) {
  return createApp({ role: "api" })
    .withModules([metricProcessModule])
    .withStores(memoryStores())
    .withConfig({ metric: { processingShards: void 0 } })
    .provide({
      "data-privacy": createApiFixture<DataPrivacyApi>({
        dropMetricContent: async () => undefined,
        redactMetricAttributes,
      }),
      trace: createApiFixture<TraceApi>({}),
      "data-retention": createApiFixture<DataRetentionApi>({
        getResolvedForProject: async () => RETAINED,
      }),
    });
}

const RETAINED = { traces: 365, scenarios: 30, experiments: 30 };

describe("metric app installation", () => {
  describe("when its pipeline registers", () => {
    /** @scenario "A module's pipeline declares each tenant's retention from data retention" */
    it("declares each tenant's retention as data retention resolves it", async () => {
      const eventing = new EventSourcing({
        enabled: false,
        processStore: InMemoryProcessStore.createForTesting(),
      });
      const runtime = await process(async () => {})
        .withEventing(eventing)
        .boot();

      try {
        const pipeline = eventing.definitions.find(
          (definition) => definition.metadata.name === "metric_processing",
        );

        await expect(
          pipeline?.open((definition) => definition.retentionPolicyResolver?.resolve("project-1")),
        ).resolves.toEqual(RETAINED);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given a process that provides the data-privacy capability", () => {
    /** @scenario "The metric capability is installed by the process that boots it" */
    it("answers under its own token and prepares an export request", async () => {
      const redactMetricAttributes = vi.fn<DataPrivacyApi["redactMetricAttributes"]>(
        async () => {},
      );
      const runtime = await process(redactMetricAttributes).boot();

      try {
        const app = runtime.service(MetricApi);

        expect(runtime.module(metricProcessModule).provided).toBe(app);

        const preparation = await app.prepareMetricDataPoints({
          tenantId: "project-1",
          organizationId: "organization-1",
          request: GAUGE_REQUEST,
          piiRedactionLevel: "STRICT",
          acceptedAt: 1_800_000_000_000,
        });

        expect(preparation.rejectedDataPoints).toBe(0);
        expect(preparation.accepted.map(({ dataPoint }) => dataPoint.metricName)).toEqual([
          "gauge",
        ]);
        expect(redactMetricAttributes).toHaveBeenCalled();
      } finally {
        await runtime.stop();
      }
    });
  });
});
