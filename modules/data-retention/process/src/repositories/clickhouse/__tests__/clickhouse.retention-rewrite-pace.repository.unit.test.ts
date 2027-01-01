/**
 * @vitest-environment node
 * How the rewrite looks for rows to change, and how unfinished updates are counted, by statement.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import type { QueryRequest } from "@langwatch/clickhouse-client";
import { createTestLogger } from "@langwatch/test-harness";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseRetroactiveRetentionRepository } from "../clickhouse.retroactive-retention.repository.ts";

/**
 * A server of `replicas`; `look` answers each look for rows, `count` each count of updates, and
 * `uncovered` how many of its tables have a replica the cluster does not reach. `tables` is how
 * many replicated tables it holds.
 */
function server({
  tables = 2,
  replicas = 1,
  clusterHosts = replicas,
  uncovered = () => 0,
  look = () => [],
  count = () => 0,
}: {
  tables?: number;
  replicas?: number;
  clusterHosts?: number;
  uncovered?: () => number;
  look?: (request: QueryRequest) => unknown[];
  count?: (request: QueryRequest) => number;
}) {
  const { logger, lines } = createTestLogger();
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
            request.sql.includes("clusterAllReplicas")
              ? { uncovered: uncovered() }
              : { tables, replicas },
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
  const repository = ClickHouseRetroactiveRetentionRepository.create({ clickhouse, logger });
  const raise = () =>
    repository.raiseRetention({ projectId: "project-1", category: "traces", newRetentionDays: 91 });
  return { lines, queries, raise, repository, updated };
}

/** What the client throws when a server answers with an error. */
const refusing =
  ({ code, type }: { code: string; type: string }) =>
  (): never => {
    throw Object.assign(new Error(type), { code, type });
  };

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
      uncovered: refusing({ code: "497", type: "ACCESS_DENIED" }),
    },
    {
      what: "its replicas share no cluster secret",
      uncovered: refusing({ code: "516", type: "AUTHENTICATION_FAILED" }),
    },
    {
      what: "another replica does not know its user",
      uncovered: refusing({ code: "192", type: "UNKNOWN_USER" }),
    },
  ])("counts on the one reached when $what, and says so once", async ({ uncovered }) => {
    const { lines, queries, repository } = server({ replicas: 3, uncovered, count: () => 7 });

    await expect(repository.countUnfinishedRewrites({})).resolves.toBe(7);
    await expect(repository.countUnfinishedRewrites({})).resolves.toBe(7);

    expect(queries.at(-1)?.sql).toContain("FROM system.mutations");
    expect(lines.filter(({ msg }) => msg?.includes("counted on one replica"))).toHaveLength(1);
  });

  /** @scenario "A replica that is away leaves the unfinished updates uncounted" */
  it.each([
    { code: "159", type: "TIMEOUT_EXCEEDED" },
    { code: "209", type: "SOCKET_TIMEOUT" },
    { code: "210", type: "NETWORK_ERROR" },
    { code: "279", type: "ALL_CONNECTION_TRIES_FAILED" },
  ])("answers no number when its replicas cannot be compared: $type", async (failure) => {
    const { lines, repository } = server({
      replicas: 3,
      uncovered: refusing(failure),
      count: () => 7,
    });

    await expect(repository.countUnfinishedRewrites({})).rejects.toMatchObject(failure);
    expect(lines).toHaveLength(0);
  });
});

describe("given a server that lists its replicated tables and no replica of them", () => {
  /** @scenario "A server that cannot tell its replicas leaves the unfinished updates uncounted" */
  it("answers no number, and updates every table", async () => {
    const { queries, raise, repository, updated } = server({ tables: 2, replicas: 0 });

    await expect(repository.countUnfinishedRewrites({})).rejects.toThrow("how many replicas");
    const { tables } = await raise();

    expect(new Set(updated)).toEqual(new Set(tables));
    expect(looksOf(queries)).toHaveLength(0);
  });
});

describe("given a server without a replicated table", () => {
  /** @scenario "A server that cannot tell its replicas leaves the unfinished updates uncounted" */
  it("looks for rows and counts on itself", async () => {
    const { queries, raise, repository, updated } = server({
      tables: 0,
      replicas: 0,
      count: () => 4,
    });

    await expect(repository.countUnfinishedRewrites({})).resolves.toBe(4);
    await raise();

    expect(updated).toEqual([]);
    expect(looksOf(queries).every(({ sql }) => !sql.includes("clusterAllReplicas"))).toBe(true);
  });
});
