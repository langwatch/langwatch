/**
 * @vitest-environment node
 * The keyed floored twin of traces returns exactly the rows the view returns for every window,
 * over anchors that move between versions, and only ever the calling tenant's rows. FINAL is
 * printed beside, never a bar: its partition pruning drops a newer version an anchor moved back.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { readQueryLogRun } from "./attribution-widgets-measurement.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
} from "./lwql-clickhouse-harness.ts";
import { provisionFinalTwins } from "./lwql-final-twins.ts";

const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "traces");

const DAY_MS = 86_400_000;
const BASE = Date.UTC(2026, 7, 1);
/** Day `n` after the base, as ClickHouse reads a DateTime64(3) literal. */
const at = (n: number) => new Date(BASE + n * DAY_MS).toISOString().slice(0, 23).replace("T", " ");
const asTime = (n: number) => `toDateTime64('${at(n)}', 3)`;
/** Every version's UpdatedAt sits after every anchor, ordered by the version. */
const updatedAt = (version: number) => at(10 + version / 24);

type Version = {
  trace: string;
  occurredAt: number;
  version: number;
  name: string;
  tie?: string;
  spans?: number;
};

/**
 * Tenant A's keys, by the version the latest-in-order dedup keeps: keyed-5 at day 1 (its older
 * version at day 3), keyed-6 at 3, keyed-7 at 3 (moved back to 1, then forward), keyed-8 at 2
 * (only its middle version at 3), keyed-9 at 1 (a tie whose loser is at 3), keyed-10 at 2.
 */
const TENANT_A_VERSIONS: Version[] = [
  { trace: "keyed-5", occurredAt: 3, version: 1, name: "stale" },
  { trace: "keyed-5", occurredAt: 1, version: 2, name: "latest" },
  { trace: "keyed-6", occurredAt: 1, version: 1, name: "stale" },
  { trace: "keyed-6", occurredAt: 3, version: 2, name: "latest" },
  { trace: "keyed-7", occurredAt: 2, version: 1, name: "stale" },
  { trace: "keyed-7", occurredAt: 1, version: 2, name: "stale" },
  { trace: "keyed-7", occurredAt: 3, version: 3, name: "latest" },
  { trace: "keyed-8", occurredAt: 1, version: 1, name: "stale" },
  { trace: "keyed-8", occurredAt: 3, version: 2, name: "stale" },
  { trace: "keyed-8", occurredAt: 2, version: 3, name: "latest" },
  { trace: "keyed-9", occurredAt: 3, version: 1, name: "stale", tie: "1" },
  { trace: "keyed-9", occurredAt: 1, version: 1, name: "latest", tie: "2" },
  { trace: "keyed-10", occurredAt: 2, version: 1, name: "latest" },
  // Tied on the version and its tie-break, differing in name and spans: neither is the newer.
  { trace: "tied", occurredAt: 1, version: 1, name: "tied-a", spans: 1 },
  { trace: "tied", occurredAt: 1, version: 1, name: "tied-b", spans: 2 },
  // The trace tenant B also holds: every version before the windows below.
  { trace: "keyed-shared", occurredAt: 0.5, version: 1, name: "stale" },
  { trace: "keyed-shared", occurredAt: 0.6, version: 2, name: "latest" },
];
/** Tenant B: the same TraceId, its one version inside every window from day 2. */
const TENANT_B_VERSIONS: Version[] = [
  { trace: "keyed-shared", occurredAt: 3, version: 1, name: "tenant-b" },
];

/**
 * The rows the view returns per floor, `>=` then `>`, for keyed-5 to keyed-10: held here so an
 * empty answer on both sides cannot pass.
 */
const EXPECTED_ROWS: readonly { floor: number; label: string; atOrAfter: number; after: number }[] =
  [
    { floor: 0, label: "before every version", atOrAfter: 6, after: 6 },
    { floor: 1, label: "equal to the earliest", atOrAfter: 6, after: 4 },
    { floor: 1.5, label: "between days 1 and 2", atOrAfter: 4, after: 4 },
    { floor: 2, label: "equal to day 2", atOrAfter: 4, after: 2 },
    { floor: 2.5, label: "between days 2 and 3", atOrAfter: 2, after: 2 },
    { floor: 3, label: "equal to the latest", atOrAfter: 2, after: 0 },
    { floor: 4, label: "after every version", atOrAfter: 0, after: 0 },
  ];

const CASES = EXPECTED_ROWS.flatMap(({ floor, label, atOrAfter, after }) => [
  { floor, label, op: ">=", expected: atOrAfter },
  { floor, label, op: ">", expected: after },
]);

/** What one comparison printed: both sides' row counts and EXCEPT ALL both ways. */
type Compared = {
  case: string;
  twin: number;
  reference: number;
  onlyTwin: number;
  onlyReference: number;
};

describe("given traces whose anchors move between versions, in two tenants sharing a TraceId", () => {
  let harness: LangWatchQLClickHouseHarness;
  let database: string;
  let finalTwins: string;
  let asTenantA: ClickHouseClient;
  let asTenantB: ClickHouseClient;
  let asBoth: ClickHouseClient;
  const printed: Compared[] = [];

  const twin = (floor: number) => `${database}.traces__floor(lwql_floor = ${asTime(floor)})`;

  async function count(client: ClickHouseClient, sql: string): Promise<number> {
    const [row] = await selectRows<{ n: string }>(client, `SELECT count() AS n FROM (${sql})`);
    return Number(row?.n ?? Number.NaN);
  }

  /** Row counts of both reads and EXCEPT ALL both ways, as `client`; recorded for the table. */
  async function compare({
    client,
    label,
    twinSql,
    referenceSql,
    finalSql,
  }: {
    client: ClickHouseClient;
    label: string;
    twinSql: string;
    referenceSql: string;
    /** The same read with FINAL: printed for comparison only. */
    finalSql?: string;
  }): Promise<Compared> {
    const compared = {
      case: label,
      twin: await count(client, twinSql),
      reference: await count(client, referenceSql),
      onlyTwin: await count(client, `${twinSql} EXCEPT ALL ${referenceSql}`),
      onlyReference: await count(client, `${referenceSql} EXCEPT ALL ${twinSql}`),
    };
    const final = finalSql === undefined ? undefined : await count(client, finalSql);
    printed.push({ ...compared, ...(final === undefined ? {} : { final }) });
    return compared;
  }

  async function seed(tenantId: string, versions: readonly Version[]): Promise<void> {
    // One insert per version, so each stays in its own part for the read to dedup.
    for (const { trace, occurredAt, version, name, tie, spans = 0 } of versions) {
      await harness.admin.insert({
        table: `${harness.factDatabase}.trace_summaries`,
        format: "JSONEachRow",
        values: [
          {
            ProjectionId: trace,
            TenantId: tenantId,
            TraceId: trace,
            Version: tie ?? String(version),
            OccurredAt: at(occurredAt),
            CreatedAt: at(occurredAt),
            UpdatedAt: updatedAt(version),
            TraceName: name,
            SpanCount: spans,
            _retention_days: 0,
          },
        ],
      });
    }
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "keyed_floor", facts: "migrated" });
    database = harness.names.database;
    await harness.applyAsAdmin([
      `SYSTEM STOP MERGES ${harness.factDatabase}.trace_summaries`,
      ...LangWatchQLViewProvisioningService.create().setupStatements({
        names: harness.names,
        sourceDatabase: harness.factDatabase,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ]);
    await harness.applyAccessModel({ views: VIEWS, sourceDatabase: harness.factDatabase });
    finalTwins = await provisionFinalTwins({ harness, views: VIEWS });
    await seed(TENANT_A.tenantId, TENANT_A_VERSIONS);
    await seed(TENANT_B.tenantId, TENANT_B_VERSIONS);
    asTenantA = await harness.restrictedClient({ keyHash: TENANT_A.keyHash });
    asTenantB = await harness.restrictedClient({ keyHash: TENANT_B.keyHash });
    asBoth = await harness.restrictedClient({
      keyHash: [TENANT_A.keyHash, TENANT_B.keyHash].toSorted().join(","),
    });
  }, 600_000);

  afterAll(async () => {
    console.table(printed);
    await harness?.stop();
  });

  describe("when tenant A reads the keyed twin and the view through the same window", () => {
    /** @scenario "The keyed floored twin of traces returns the rows the view returns for every window" */
    it.each(CASES)(
      "returns the same $expected rows with OccurredAt $op day $floor ($label)",
      async ({ floor, op, expected, label }) => {
        const keyed = "startsWith(TraceId, 'keyed-') AND TraceId != 'keyed-shared'";
        const where = `WHERE OccurredAt ${op} ${asTime(floor)} AND ${keyed}`;

        const compared = await compare({
          client: asTenantA,
          label: `${op} day ${floor} (${label})`,
          twinSql: `SELECT * FROM ${twin(floor)} ${where}`,
          referenceSql: `SELECT * FROM ${database}.traces ${where}`,
          finalSql: `SELECT * FROM ${finalTwins}.traces ${where}`,
        });

        expect(compared).toEqual({
          case: compared.case,
          twin: expected,
          reference: expected,
          onlyTwin: 0,
          onlyReference: 0,
        });
      },
    );

    /** @scenario "The keyed floored twin of traces returns the rows the view returns for every window" */
    it("keeps each key's latest version, never the newer-looking one the floor let in", async () => {
      const unfiltered = async (floor: number, trace: string) =>
        selectRows<{ OccurredAt: string; TraceName: string }>(
          asTenantA,
          `SELECT OccurredAt, TraceName FROM ${twin(floor)} WHERE TraceId = '${trace}'`,
        );

      expect(await unfiltered(2, "keyed-5")).toEqual([
        { OccurredAt: `${at(1)}`, TraceName: "latest" },
      ]);
      expect(await unfiltered(4, "keyed-5")).toEqual([]);
      expect(await unfiltered(2.5, "keyed-8")).toEqual([
        { OccurredAt: `${at(2)}`, TraceName: "latest" },
      ]);
      expect(await unfiltered(2, "keyed-9")).toEqual([
        { OccurredAt: `${at(1)}`, TraceName: "latest" },
      ]);
    });

    /** @scenario "The keyed floored twin of traces returns the rows the view returns for every window" */
    it("returns one of a fully tied key's rows whole, as the view does", async () => {
      const tied = (from: string) =>
        selectRows<{ TraceName: string; SpanCount: number }>(
          asTenantA,
          `SELECT TraceName, SpanCount FROM ${from} WHERE TraceId = 'tied'`,
        );
      const seeded = [
        { TraceName: "tied-a", SpanCount: 1 },
        { TraceName: "tied-b", SpanCount: 2 },
      ];

      for (const rows of [await tied(twin(1)), await tied(`${database}.traces`)]) {
        expect(rows).toHaveLength(1);
        expect(seeded).toContainEqual(rows[0]);
      }
    });

    /** @scenario "The keyed floored twin of traces returns the rows the view returns for every window" */
    it("floors each side of a self-join by its own bound and returns the view's rows", async () => {
      const sql =
        `SELECT a.TraceId AS id, b.TraceName AS name FROM ${database}.traces AS a ` +
        `INNER JOIN ${database}.traces AS b ON b.TraceId = a.TraceId ` +
        `WHERE a.OccurredAt >= ${asTime(1.5)} AND b.OccurredAt >= ${asTime(2.5)} ` +
        "AND startsWith(a.TraceId, 'keyed-')";
      const sent = floorLangWatchQLDedup({ sql, database, views: VIEWS, keyedFloor: true });

      expect(sent.match(/traces__floor\(lwql_floor = /g) ?? []).toHaveLength(2);
      expect(
        await compare({
          client: asTenantA,
          label: "self-join, a >= day 1.5 and b >= day 2.5",
          twinSql: sent,
          referenceSql: sql,
          finalSql: sql.replaceAll(`${database}.traces`, `${finalTwins}.traces`),
        }),
      ).toMatchObject({ twin: 2, reference: 2, onlyTwin: 0, onlyReference: 0 });
    });
  });

  describe("when a statement names its count after the view it reads", () => {
    /** @scenario "A count named like traces is read through its twin and counts what the view does" */
    it("is sent to the twin, runs as the restricted identity and counts as the view", async () => {
      const executor = ClickHouseLangWatchQLExecutorRepository.create({
        connection: {
          ...harness.restrictedConnection(),
          database,
          tenantSetting: harness.names.tenantSetting,
        },
      });
      const sql = `SELECT count() AS traces FROM traces WHERE OccurredAt >= ${asTime(1.5)}`;
      const sent = floorLangWatchQLDedup({ sql, database, views: VIEWS, keyedFloor: true });
      const countOf = async (statement: string) => {
        const projectIds = [`keyed-floor-named-count-${Date.now()}`];
        const result = await executor.execute({
          sql: statement,
          tenantCapability: TENANT_A.keyHash,
          projectIds,
        });
        return Number(result.rows[0]?.traces);
      };
      try {
        const twinCount = await countOf(sent);
        const viewCount = await countOf(sql);

        expect(sent).toContain("traces__floor(");
        expect(viewCount).toBe(4);
        expect(twinCount).toBe(viewCount);
      } finally {
        await executor.close();
      }
    });
  });

  describe("when two tenants hold the same TraceId", () => {
    const shared = "TraceId = 'keyed-shared'";

    /** @scenario "The keyed floored twin of traces returns only the calling tenant's rows" */
    it("answers tenant A as the view does, with none of tenant B's rows", async () => {
      const where = `WHERE OccurredAt >= ${asTime(0)} AND startsWith(TraceId, 'keyed-')`;
      const rows = await selectRows<{ TenantId: string }>(
        asTenantA,
        `SELECT DISTINCT TenantId FROM ${twin(0)} ${where}`,
      );

      expect(rows).toEqual([{ TenantId: TENANT_A.tenantId }]);
      expect(
        await compare({
          client: asTenantA,
          label: "tenant A, >= day 0, against the view",
          twinSql: `SELECT * FROM ${twin(0)} ${where}`,
          referenceSql: `SELECT * FROM ${database}.traces ${where}`,
        }),
      ).toMatchObject({ twin: 7, reference: 7, onlyTwin: 0, onlyReference: 0 });
    });

    /** @scenario "The keyed floored twin of traces returns only the calling tenant's rows" */
    it("gives tenant A nothing for a window only tenant B's version reaches", async () => {
      expect(await count(asTenantA, `SELECT * FROM ${twin(2)} WHERE ${shared}`)).toBe(0);
      expect(
        await count(
          asTenantA,
          `SELECT * FROM ${twin(2)} WHERE ${shared} AND OccurredAt >= ${asTime(2)}`,
        ),
      ).toBe(0);
    });

    /** @scenario "The keyed floored twin of traces returns only the calling tenant's rows" */
    it("answers tenant B with its own version and none of tenant A's", async () => {
      expect(
        await selectRows(asTenantB, `SELECT TenantId, TraceName FROM ${twin(2)} WHERE ${shared}`),
      ).toEqual([{ TenantId: TENANT_B.tenantId, TraceName: "tenant-b" }]);
    });

    /** @scenario "The keyed floored twin of traces returns only the calling tenant's rows" */
    it("answers a key reading both tenants with the union the view gives it", async () => {
      const where = `WHERE OccurredAt >= ${asTime(0)} AND startsWith(TraceId, 'keyed-')`;

      expect(
        await compare({
          client: asBoth,
          label: "tenants A and B, >= day 0, against the view",
          twinSql: `SELECT * FROM ${twin(0)} ${where}`,
          referenceSql: `SELECT * FROM ${database}.traces ${where}`,
        }),
      ).toMatchObject({ twin: 8, reference: 8, onlyTwin: 0, onlyReference: 0 });
    });

    /** @scenario "The keyed floored twin of traces returns only the calling tenant's rows" */
    it("reads no more for tenant A when tenant B's history grows tenfold", async () => {
      const executor = ClickHouseLangWatchQLExecutorRepository.create({
        connection: {
          ...harness.restrictedConnection(),
          database,
          tenantSetting: harness.names.tenantSetting,
        },
      });
      const sql = `SELECT count() AS n FROM traces__floor(lwql_floor = ${asTime(2)}) AS traces WHERE OccurredAt >= ${asTime(2)}`;
      const bytesReadAsTenantA = async (run: string) => {
        const projectIds = [`keyed-floor-growth-${run}-${Date.now()}`];
        await executor.execute({ sql, tenantCapability: TENANT_A.keyHash, projectIds });
        return (await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) }))
          .bytesRead;
      };
      try {
        const before = await bytesReadAsTenantA("before");
        const [row] = await selectRows<{ n: string }>(
          harness.admin,
          `SELECT count() AS n FROM ${harness.factDatabase}.trace_summaries`,
        );
        const growth = Math.max(1_000, 10 * Number(row?.n));
        await harness.applyAsAdmin([
          `INSERT INTO ${harness.factDatabase}.trace_summaries ` +
            "(ProjectionId, TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, _retention_days) " +
            `SELECT concat('b-history-', toString(number)), '${TENANT_B.tenantId}', concat('b-history-', toString(number)), '1', ` +
            `${asTime(0)}, ${asTime(0)}, ${asTime(0)}, 'b-history', 0 FROM numbers(${growth})`,
        ]);
        const after = await bytesReadAsTenantA("after");
        console.table({
          tenantA: { bytesReadBefore: before, bytesReadAfter: after, tenantBRowsAdded: growth },
        });

        expect(before).toBeGreaterThan(0);
        expect(after).toBeLessThanOrEqual(before * 1.1);
      } finally {
        await executor.close();
      }
    });
  });
});
