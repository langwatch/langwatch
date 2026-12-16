/**
 * @vitest-environment node
 * Spec: modules/metric/specs/metric-processing.feature
 */
import { describe, it } from "vitest";

import { MemoryMetricRepositories } from "../memory/memory.metric.repositories.ts";
import {
  CUMULATIVE_INCREASE_CASES,
  expectCumulativeIncreases,
} from "./support/cumulative-increase.cases.ts";

describe("given cumulative points in the metric memory store", () => {
  /** @scenario "A cumulative series' usage in a period is what it grew by" */
  it.each(CUMULATIVE_INCREASE_CASES)("$name", async (testCase) => {
    await expectCumulativeIncreases({
      testCase,
      backend: MemoryMetricRepositories.create(),
      periodStartMs: 1_800_000_000_000,
      tenantId: "project-1",
    });
  });
});
