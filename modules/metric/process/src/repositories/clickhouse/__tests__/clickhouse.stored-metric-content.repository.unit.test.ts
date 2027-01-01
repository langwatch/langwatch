/** @see modules/metric/specs/metric-processing.feature */
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ClickHouseStoredMetricContentRepository } from "../clickhouse.stored-metric-content.repository.ts";

const row = {
  RecordScope: "scope",
  RecordName: "name",
  FieldNames: ["prompt"],
  Records: 1,
  RecordsSinceChange: 1,
  OldestAtMs: 1,
};
const search = {
  tenantId: "project_1",
  filter: { logFields: ["prompt"], metricFields: ["prompt"], bodyEvents: [], bodyScopes: [] },
  since: 0,
  changedAt: 0,
};

function repositoryOver({ groups }: { groups: number }) {
  return ClickHouseStoredMetricContentRepository.create(
    createApiFixture<ClickHouseQueryClient>({
      /** As ClickHouse does, never more rows than the query's own limit. */
      query: async ({ params }) => {
        const length = Math.min(groups, Number(params?.groupLimit));
        return { rows: Array.from({ length }, () => row) } as never;
      },
    }),
  );
}

describe("given a project whose metric points fall into many groups", () => {
  /** @scenario "Metric points in too many groups are not summed" */
  it("answers 5,000 groups and refuses more, as a cut sum would be wrong", async () => {
    await expect(repositoryOver({ groups: 5000 }).countFieldGroups(search)).resolves.toHaveLength(
      5000,
    );
    await expect(repositoryOver({ groups: 5001 }).countFieldGroups(search)).rejects.toThrow(
      "More than 5000 groups",
    );
  });
});
