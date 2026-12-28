import { describe, expect, it } from "vitest";

import { point } from "../../app/__tests__/metric.fixture.ts";
import { MemoryMetricRepositories } from "../../repositories/memory/memory.metric.repositories.ts";
import { StoredMetricContentService } from "../stored-metric-content.service.ts";

const filter = { logFields: [], metricFields: ["error.message"], bodyEvents: [], bodyScopes: [] };

describe("StoredMetricContentService", () => {
  /** @scenario "Kept metric content counts only points that hold a dropped field" */
  it("counts the points whose group the rules say holds a dropped field", async () => {
    const { dataPoints, storedContent } = MemoryMetricRepositories.create();
    const holding = { metricName: "errors", pointAttributeKeys: ["error.message"] };
    await dataPoints.ensureDataPoints({
      points: [
        point({ ...holding, timeUnixMs: 100 }),
        point({ ...holding, timeUnixMs: 300 }),
        point({ ...holding, timeUnixMs: 200, metricName: "other" }),
        point({ timeUnixMs: 50 }),
      ],
      retentionDays: 30,
    });
    const service = StoredMetricContentService.create({
      stored: storedContent,
      rules: {
        getDroppedFieldFilter: async () => filter,
        judgeStoredFields: async ({ groups }) =>
          groups.map(({ recordName }) => (recordName === "errors" ? "coding_agent" : "none")),
      },
    });

    await expect(
      service.countStoredMetricContent({
        projectId: "project-1",
        categories: ["input"],
        since: 0,
        changedAt: 200,
      }),
    ).resolves.toEqual({ records: 2, recordsSinceChange: 1, oldestAt: 100 });
  });
});
