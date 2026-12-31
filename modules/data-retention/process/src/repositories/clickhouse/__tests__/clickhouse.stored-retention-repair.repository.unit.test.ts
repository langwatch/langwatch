import type { QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseStoredRetentionRepairRepository } from "../clickhouse.stored-retention-repair.repository.ts";

/** A server of one replica that lists the update as running, with this as its last fail reason. */
const repositoryOver = ({ failReason }: { failReason: string }) =>
  ClickHouseStoredRetentionRepairRepository.create({
    clickhouse: clickHouseQueryClientDouble({
      query: async ({ table }: QueryRequest) => ({
        rows:
          table === "system.mutations"
            ? [{ hosts: 1, done: 0, killed: 0, failReason }]
            : [{ replicas: 1 }],
      }),
    }),
  });

const UPDATE = { table: "stored_spans", updateId: "update-1" };

describe("given an update the server still runs", () => {
  /** @scenario "An update whose part the server cancelled is waited for" */
  it("can still finish when the listed reason is a cancelled part, and cannot for another", async () => {
    const cancelled = repositoryOver({
      failReason: "Code: 236. DB::Exception: Cancelled mutating parts. (ABORTED)",
    });
    const failing = repositoryOver({ failReason: "Code: 241. Memory limit exceeded" });

    expect(await cancelled.findUpdate(UPDATE)).toEqual({ isDone: false, failReason: null });
    expect(await failing.findUpdate(UPDATE)).toEqual({
      isDone: false,
      failReason: "Code: 241. Memory limit exceeded",
    });
  });
});
