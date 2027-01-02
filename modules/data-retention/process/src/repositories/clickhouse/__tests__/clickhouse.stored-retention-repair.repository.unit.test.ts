import { FAIL_REASON_SQL, type QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseStoredRetentionRepairRepository } from "../clickhouse.stored-retention-repair.repository.ts";

/** Two replicas that still run the update for this reason, and the statements they were asked. */
function clusterListing({ failReason }: { failReason: string }) {
  const asked: string[] = [];
  const repository = ClickHouseStoredRetentionRepairRepository.create({
    clickhouse: clickHouseQueryClientDouble({
      query: async ({ table, sql }: QueryRequest) => {
        if (table === "system.replicas")
          return { rows: [{ tables: 1, replicas: 2, uncovered: 0 }] };
        if (table === "system.clusters") return { rows: [{ cluster: "main", hosts: 2 }] };
        asked.push(sql);
        return { rows: [{ hosts: 2, done: 0, killed: 0, failReason }] };
      },
    }),
  });
  return { repository, asked };
}

const UPDATE = { table: "stored_spans", updateId: "update-1" };
const MEMORY = "Code: 241. Memory limit exceeded";

describe("given an update the server still runs", () => {
  /** @scenario "An update whose part the server cancelled is waited for" */
  it.each([
    { listed: "", failReason: null },
    { listed: MEMORY, failReason: MEMORY },
  ])("reads '$listed' over the replicas without their cancelled parts", async (update) => {
    const { repository, asked } = clusterListing({ failReason: update.listed });

    expect(await repository.findUpdate(UPDATE)).toEqual({
      isDone: false,
      failReason: update.failReason,
    });
    expect(asked).toEqual([expect.stringContaining(`max(${FAIL_REASON_SQL}) AS failReason`)]);
    expect(asked).toEqual([
      expect.stringContaining("clusterAllReplicas('main', system.mutations)"),
    ]);
  });
});
