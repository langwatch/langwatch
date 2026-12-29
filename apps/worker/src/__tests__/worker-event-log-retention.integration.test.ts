/**
 * Only customer telemetry expires (Alex, 2026-10-09): an aggregate type the event-log retention
 * policy does not list is kept forever, so a new telemetry pipeline must name its category there.
 * @see specs/data-retention/ingestion-stamping.feature
 */
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { RETENTION_CLASS_BY_AGGREGATE_TYPE } from "@langwatch/data-retention-contract/event-log-retention-policy";
import { pipelineRetentionOf } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";
import { bootMemoryWorker } from "./worker-memory-boot.fixture.ts";

/** A project's own setting, different for each category and from every default. */
const PROJECT_RETENTION = { traces: 371, scenarios: 91, experiments: 182, indefinite: 0 };
/** Events that belong to no project's telemetry, each on a period its own pipeline states. */
const OWN_PERIOD_DAYS: Readonly<Record<string, number>> = { digest_send: 49, signup_card: 90 };

describe("the worker's event-log retention coverage", () => {
  /** @scenario "Every aggregate type the worker registers is classified" */
  it("lists every registered pipeline's aggregate type in the event-log retention policy", async () => {
    const { runtime, eventing } = await bootMemoryWorker();

    try {
      const unclassified = eventing.definitions
        .map((definition) => definition.metadata.aggregateType)
        .filter(
          (aggregateType) => !Object.hasOwn(RETENTION_CLASS_BY_AGGREGATE_TYPE, aggregateType),
        );
      expect(unclassified).toEqual([]);
    } finally {
      await runtime.stop();
    }
  }, 120_000);

  /** @scenario "Every aggregate type whose events expire states its tenants' retention" */
  it("answers the project's own setting for every expiring aggregate type", async () => {
    // Data retention's own events never expire, so a stand-in for it hides no aggregate type.
    const { runtime, eventing } = await bootMemoryWorker({
      modules: processModules.filter(({ name }) => name !== "data-retention"),
      peers: {
        "data-retention": createApiFixture<DataRetentionApi>({
          getResolvedForProject: async () => PROJECT_RETENTION,
        }),
      },
    });

    try {
      const { definitions } = eventing;
      const expiring = [...new Set(definitions.map(({ metadata }) => metadata.aggregateType))]
        .map((aggregateType) => ({
          aggregateType,
          retentionClass: RETENTION_CLASS_BY_AGGREGATE_TYPE[aggregateType] ?? "indefinite",
        }))
        .filter(({ retentionClass }) => retentionClass !== "indefinite");
      const answers = await Promise.all(
        expiring.map(async ({ aggregateType, retentionClass }) => {
          const policy = await pipelineRetentionOf({ definitions, aggregateType })?.resolve(
            "project-1",
          );
          return { aggregateType, days: policy?.[retentionClass] };
        }),
      );
      const expected = expiring.map(({ aggregateType, retentionClass }) => ({
        aggregateType,
        days: OWN_PERIOD_DAYS[aggregateType] ?? PROJECT_RETENTION[retentionClass],
      }));

      expect(expiring.length).toBeGreaterThan(0);
      expect(answers).toEqual(expected);
    } finally {
      await runtime.stop();
    }
  }, 120_000);
});
