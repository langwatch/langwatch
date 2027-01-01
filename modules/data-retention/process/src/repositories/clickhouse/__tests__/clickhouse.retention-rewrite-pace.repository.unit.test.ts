/**
 * @vitest-environment node
 * How the rewrite looks for rows to change, and how unfinished updates are counted, by statement.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import type { QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseRetroactiveRetentionRepository } from "../clickhouse.retroactive-retention.repository.ts";

/**
 * A server of `replicas`; `look` answers each look for rows, `count` each count of updates, and
 * `uncovered` how many of its tables have a replica the cluster does not reach.
 */
function server({
  replicas = 1,
  clusterHosts = replicas,
  uncovered = () => 0,
  look = () => [],
  count = () => 0,
}: {
  replicas?: number;
  clusterHosts?: number;
  uncovered?: () => number;
  look?: (request: QueryRequest) => unknown[];
  count?: (request: QueryRequest) => number;
}) {
  const updated: (string | undefined)[] = [];
  const queries: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    idIndexes: () => ({ declarations: () => [] }),
    async command(request: QueryRequest): Promise<void> {
      updated.push(request.table);
    },
    async query(request: QueryRequest): Promise<{ rows: unknown[] }> {
      queries.push(request);
      if (request.table === "system.replicas") {
        return {
          rows: [
            request.sql.includes("clusterAllReplicas") ? { uncovered: uncovered() } : { replicas },
          ],
        };
      }
      if (request.table === "system.clusters") {
        return { rows: [{ cluster: "main", hosts: clusterHosts }] };
      }
      if (request.table === "system.tables") return { rows: [] };
      if (request.sql.includes("uniqExact(mutation_id)")) {
        return { rows: [{ running: count(request) }] };
      }
      if (request.table === "system.mutations") return { rows: [] };
      return { rows: look(request) };
    },
  });
  const repository = ClickHouseRetroactiveRetentionRepository.create({ clickhouse });
  const raise = () =>
    repository.raiseRetention({ projectId: "project-1", category: "traces", newRetentionDays: 91 });
  return { queries, raise, repository, updated };
}

const looksOf = (queries: readonly QueryRequest[]) =>
  queries.filter(({ sql }) => sql.startsWith("SELECT 1 AS held"));

describe("given the server cannot say whether a table has a row to change", () => {
  describe("when the project's traces are raised", () => {
    /** @scenario "A look for rows that fails sends the update" */
    it("updates that table and leaves alone the ones without a row", async () => {
      const { raise, updated } = server({
        look: ({ table }) => {
          if (table === "stored_spans") throw new Error("TIMEOUT_EXCEEDED");
          return [];
        },
      });

      const { tables } = await raise();

      expect(updated).toEqual(["stored_spans"]);
      expect(tables).toContain("trace_summaries");
    });

    /** @scenario "A look for rows that fails sends the update" */
    it.each([
      { what: "has too few hosts", clusterHosts: 1, uncovered: () => 0 },
      { what: "misses a replica of one table", clusterHosts: 3, uncovered: () => 1 },
    ])("updates every table when its cluster $what", async ({ clusterHosts, uncovered }) => {
      const { queries, raise, updated } = server({ replicas: 3, clusterHosts, uncovered });

      const { tables } = await raise();

      expect(new Set(updated)).toEqual(new Set(tables));
      expect(looksOf(queries)).toHaveLength(0);
    });
  });
});

describe("given a server of three replicas", () => {
  /** @scenario "Every replica is asked whether a row has to change" */
  it("looks for rows and counts unfinished updates on all three", async () => {
    const { queries, raise, repository } = server({ replicas: 3 });

    await raise();
    await repository.countUnfinishedRewrites({});

    const looks = looksOf(queries);
    expect(looks.length).toBeGreaterThan(1);
    for (const { table, sql, params } of looks) {
      expect(sql).toContain(`FROM clusterAllReplicas('main', currentDatabase(), ${table}) WHERE`);
      expect(sql).toContain("WHERE TenantId = {tenantId:String} AND ");
      expect(params).toEqual({ tenantId: "project-1", retentionDays: 91 });
    }
    expect(queries.at(-1)?.sql).toContain("FROM clusterAllReplicas('main', system.mutations)");
  });

  /** @scenario "A replica that is away leaves the unfinished updates uncounted" */
  it("answers no number when one of them is away", async () => {
    const away = new Error("ALL_CONNECTION_TRIES_FAILED");
    const { repository } = server({
      replicas: 3,
      count: ({ sql }) => {
        if (sql.includes("clusterAllReplicas")) throw away;
        return 0;
      },
    });

    await expect(repository.countUnfinishedRewrites({})).rejects.toBe(away);
  });

  /** @scenario "Servers that cannot be asked together are counted on the one reached" */
  it.each([
    { what: "its cluster misses a replica of one table", uncovered: () => 1 },
    {
      what: "its user may not read over a cluster",
      uncovered: () => {
        throw Object.assign(new Error("Not enough privileges"), { code: "497" });
      },
    },
  ])("counts on the one reached when $what", async ({ uncovered }) => {
    const { queries, repository } = server({ replicas: 3, uncovered, count: () => 7 });

    await expect(repository.countUnfinishedRewrites({})).resolves.toBe(7);
    expect(queries.at(-1)?.sql).toContain("FROM system.mutations");
  });
});
