import type { MetricDataPointPreparation } from "@langwatch/metric-contract";
import { describe, expect, it } from "vitest";

import { MemoryMetricRepositories } from "../../repositories/memory/memory.metric.repositories.ts";
import type { MetricPreparation, MetricPreparationInput } from "../metric.service.ts";
import { MetricService } from "../metric.service.ts";

class RecordingPreparation implements MetricPreparation {
  input: MetricPreparationInput | null = null;

  async prepare(input: MetricPreparationInput): Promise<MetricDataPointPreparation> {
    this.input = input;
    return { accepted: [], rejectedDataPoints: 0, errors: [] };
  }
}

describe("MetricService", () => {
  it("delegates canonical preparation to its composed preparation service", async () => {
    const preparation = new RecordingPreparation();
    const service = MetricService.create({
      preparation,
      cumulativeIncreases: MemoryMetricRepositories.create().cumulativeIncreases,
    });

    await service.prepareMetricDataPoints({
      tenantId: "project_1",
      organizationId: "organization_1",
      request: { resourceMetrics: [] },
      piiRedactionLevel: "STRICT",
      acceptedAt: 1_774_560_000_000,
    });

    expect(preparation.input).toEqual({
      tenantId: "project_1",
      organizationId: "organization_1",
      request: { resourceMetrics: [] },
      piiRedactionLevel: "STRICT",
      acceptedAt: 1_774_560_000_000,
    });
  });
});
