/**
 * Only customer telemetry expires (Alex, 2026-10-09): an aggregate type the event-log retention
 * policy does not list is kept forever, so a new telemetry pipeline must name its category there.
 * @see specs/data-retention/ingestion-stamping.feature
 */
import { RETENTION_CLASS_BY_AGGREGATE_TYPE } from "@langwatch/data-retention-contract/event-log-retention-policy";
import { pipelineRetentionOf } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { bootMemoryWorker } from "./worker-memory-boot.fixture.ts";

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
  it("finds the retention of every expiring aggregate type on a registered pipeline", async () => {
    const { runtime, eventing } = await bootMemoryWorker();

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
      const undeclared = answers.filter(({ days }) => days === undefined);

      expect(expiring.length).toBeGreaterThan(0);
      expect(undeclared.map(({ aggregateType }) => aggregateType).toSorted()).toEqual([]);
    } finally {
      await runtime.stop();
    }
  }, 120_000);
});
