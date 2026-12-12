/**
 * @vitest-environment node
 * The keyed floored twins of evaluations, simulations and coding_sessions return exactly the rows
 * each view returns for every window, over time columns that move between versions; with the
 * keyed floor off, a bounded read is sent as written.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  LWQL_KEYED_FLOOR_FLAG,
  LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
} from "../../rules/lwql-view-dedup-shape.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  measureQuery,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
} from "./lwql-clickhouse-harness.ts";

/** Each view, its source table, its key, its floor column and the column the test labels. */
const RUNS = [
  {
    view: "evaluations",
    table: "evaluation_runs",
    key: "EvaluationId",
    time: "ScheduledAt",
    label: "Details",
  },
  {
    view: "simulations",
    table: "simulation_runs",
    key: "ScenarioRunId",
    time: "StartedAt",
    label: "Name",
  },
] as const;

const VIEWS = LWQL_VIEW_CATALOG.filter(
  (view) => view.name === "coding_sessions" || RUNS.some((run) => run.view === view.name),
);

const DAY_MS = 86_400_000;
const BASE = Date.UTC(2026, 7, 1);
/** Day `n` after the base, as ClickHouse reads a DateTime64(3) literal. */
const at = (n: number) => new Date(BASE + n * DAY_MS).toISOString().slice(0, 23).replace("T", " ");
const asTime = (n: number) => `toDateTime64('${at(n)}', 3)`;
/** Every version's UpdatedAt sits after every time, ordered by the version. */
const updatedAt = (version: number) => at(10 + version / 24);

type Version = { id: string; time: number; version: number; label: string; tie?: string };

/**
 * Keys by the version the latest-in-order dedup keeps: keyed-5 at day 1 (its older version at
 * day 3), keyed-6 at 3, keyed-7 at 3 (moved back to 1, then forward), keyed-8 at 2 (only its
 * middle version at 3), keyed-9 at 1 (a tie whose loser is at 3), keyed-10 at 2.
 */
const VERSIONS: Version[] = [
  { id: "keyed-5", time: 3, version: 1, label: "stale" },
  { id: "keyed-5", time: 1, version: 2, label: "latest" },
  { id: "keyed-6", time: 1, version: 1, label: "stale" },
  { id: "keyed-6", time: 3, version: 2, label: "latest" },
  { id: "keyed-7", time: 2, version: 1, label: "stale" },
  { id: "keyed-7", time: 1, version: 2, label: "stale" },
  { id: "keyed-7", time: 3, version: 3, label: "latest" },
  { id: "keyed-8", time: 1, version: 1, label: "stale" },
  { id: "keyed-8", time: 3, version: 2, label: "stale" },
  { id: "keyed-8", time: 2, version: 3, label: "latest" },
  { id: "keyed-9", time: 3, version: 1, label: "stale", tie: "1" },
  { id: "keyed-9", time: 1, version: 1, label: "latest", tie: "2" },
  { id: "keyed-10", time: 2, version: 1, label: "latest" },
];

/** The rows each view returns per floor, `>=` then `>`: held here so two empty answers fail. */
const EXPECTED_ROWS: readonly { floor: number; atOrAfter: number; after: number }[] = [
  { floor: 0, atOrAfter: 6, after: 6 },
  { floor: 1, atOrAfter: 6, after: 4 },
  { floor: 1.5, atOrAfter: 4, after: 4 },
  { floor: 2, atOrAfter: 4, after: 2 },
  { floor: 2.5, atOrAfter: 2, after: 2 },
  { floor: 3, atOrAfter: 2, after: 0 },
  { floor: 4, atOrAfter: 0, after: 0 },
];

/**
 * coding_sessions' in-tuple dedup keeps the highest UpdatedAt per session: s-moved at day 1 (its
 * older version at 3), s-forward at 3, s-middle at 2 (only its middle version at 3), s-one at 2.
 */
const SESSION_VERSIONS: Version[] = [
  { id: "s-moved", time: 3, version: 1, label: "stale" },
  { id: "s-moved", time: 1, version: 2, label: "latest" },
  { id: "s-forward", time: 1, version: 1, label: "stale" },
  { id: "s-forward", time: 3, version: 2, label: "latest" },
  { id: "s-middle", time: 1, version: 1, label: "stale" },
  { id: "s-middle", time: 3, version: 2, label: "stale" },
  { id: "s-middle", time: 2, version: 3, label: "latest" },
  { id: "s-one", time: 2, version: 1, label: "latest" },
];

/**
 * One SessionId under both tenants: tenant A's versions sit before every floor, tenant B's one
 * version is inside every window from day 2, so only tenant B's version reaches the key set.
 */
const SHARED_SESSION = "s-shared";
const shared = (time: number, version: number, label: string): Version => ({
  id: SHARED_SESSION,
  time,
  version,
  label,
});
const SHARED_VERSIONS: { tenantId: string; session: Version }[] = [
  { tenantId: TENANT_A.tenantId, session: shared(-1, 1, "stale") },
  { tenantId: TENANT_A.tenantId, session: shared(-0.9, 2, "latest") },
  { tenantId: TENANT_B.tenantId, session: shared(3, 1, "tenant-b") },
];

/**
 * Keys whose every version sits weeks before every floor, in older partitions, so the views
 * dedup a history the windowed reads never return and the counts above do not move.
 */
const HISTORY_ROWS = 300;
const HISTORY_DAY = -60;
const historyIds = Array.from({ length: HISTORY_ROWS }, (_, n) => `history-${n}`);

/** The sessions the view returns per floor, `>=` then `>`. */
const SESSION_ROWS: readonly { floor: number; atOrAfter: number; after: number }[] = [
  { floor: 0, atOrAfter: 4, after: 4 },
  { floor: 1, atOrAfter: 4, after: 3 },
  { floor: 1.5, atOrAfter: 3, after: 3 },
  { floor: 2, atOrAfter: 3, after: 1 },
  { floor: 2.5, atOrAfter: 1, after: 1 },
  { floor: 3, atOrAfter: 1, after: 0 },
  { floor: 4, atOrAfter: 0, after: 0 },
];

const SESSION_CASES = SESSION_ROWS.flatMap(({ floor, atOrAfter, after }) => [
  { floor, op: ">=", expected: atOrAfter },
  { floor, op: ">", expected: after },
]);

const CASES = RUNS.flatMap((run) =>
  EXPECTED_ROWS.flatMap(({ floor, atOrAfter, after }) => [
    { ...run, floor, op: ">=", expected: atOrAfter },
    { ...run, floor, op: ">", expected: after },
  ]),
);

describe("given runs and sessions whose time column moves between versions", () => {
  let harness: LangWatchQLClickHouseHarness;
  let database: string;
  let asTenantA: ClickHouseClient;
  let asTenantB: ClickHouseClient;

  /** Off, only release_lwql_keyed_floor is on: that flag opens traces alone, never these views. */
  const send = ({ sql, moreViews }: { sql: string; moreViews: boolean }) =>
    floorLangWatchQLDedup({
      sql,
      database,
      views: VIEWS,
      keyedFloor: new Set([moreViews ? LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG : LWQL_KEYED_FLOOR_FLAG]),
    });

  async function count(sql: string): Promise<number> {
    const [row] = await selectRows<{ n: string }>(asTenantA, `SELECT count() AS n FROM (${sql})`);
    return Number(row?.n ?? Number.NaN);
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "keyed_floor_runs", facts: "migrated" });
    database = harness.names.database;
    await harness.applyAsAdmin([
      ...[...RUNS.map(({ table }) => table), "coding_agent_sessions"].map(
        (table) => `SYSTEM STOP MERGES ${harness.factDatabase}.${table}`,
      ),
      ...LangWatchQLViewProvisioningService.create().setupStatements({
        names: harness.names,
        sourceDatabase: harness.factDatabase,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ]);
    await harness.applyAccessModel({ views: VIEWS, sourceDatabase: harness.factDatabase });
    // One insert per version, so each stays in its own part for the read to dedup.
    for (const { table, key, time, label } of RUNS) {
      for (const version of VERSIONS) {
        await harness.admin.insert({
          table: `${harness.factDatabase}.${table}`,
          format: "JSONEachRow",
          values: [
            {
              ProjectionId: version.id,
              TenantId: TENANT_A.tenantId,
              [key]: version.id,
              Version: version.tie ?? String(version.version),
              [time]: at(version.time),
              CreatedAt: at(version.time),
              UpdatedAt: updatedAt(version.version),
              [label]: version.label,
            },
          ],
        });
      }
    }
    for (const { table, key, time, label } of RUNS) {
      await harness.admin.insert({
        table: `${harness.factDatabase}.${table}`,
        format: "JSONEachRow",
        values: historyIds.map((id) => ({
          ProjectionId: id,
          TenantId: TENANT_A.tenantId,
          [key]: id,
          Version: "1",
          [time]: at(HISTORY_DAY),
          CreatedAt: at(HISTORY_DAY),
          UpdatedAt: updatedAt(1),
          [label]: "history",
        })),
      });
    }
    await harness.admin.insert({
      table: `${harness.factDatabase}.coding_agent_sessions`,
      format: "JSONEachRow",
      values: historyIds.map((id) => ({
        TenantId: TENANT_A.tenantId,
        SessionId: id,
        Version: "1",
        StartedAt: at(HISTORY_DAY),
        CreatedAt: at(HISTORY_DAY),
        UpdatedAt: updatedAt(1),
        Title: "history",
      })),
    });
    const sessions = [
      ...SESSION_VERSIONS.map((session) => ({ tenantId: TENANT_A.tenantId, session })),
      ...SHARED_VERSIONS,
    ];
    for (const {
      tenantId,
      session: { id, time, version, label },
    } of sessions) {
      await harness.admin.insert({
        table: `${harness.factDatabase}.coding_agent_sessions`,
        format: "JSONEachRow",
        values: [
          {
            TenantId: tenantId,
            SessionId: id,
            Version: "1",
            StartedAt: at(time),
            CreatedAt: at(time),
            UpdatedAt: updatedAt(version),
            Title: label,
          },
        ],
      });
    }
    asTenantA = await harness.restrictedClient({ keyHash: TENANT_A.keyHash });
    asTenantB = await harness.restrictedClient({ keyHash: TENANT_B.keyHash });
  }, 600_000);

  afterAll(async () => {
    await harness?.stop();
  });

  describe("when release_lwql_keyed_floor_more_views is on", () => {
    /** @scenario "The keyed floored twins of evaluations and simulations return the rows each view returns for every window" */
    it.each(CASES)(
      "reads the $view twin and returns the same $expected rows with $time $op day $floor",
      async ({ view, time, floor, op, expected }) => {
        const sql = `SELECT * FROM ${database}.${view} WHERE ${time} ${op} ${asTime(floor)}`;
        const sent = send({ sql, moreViews: true });

        expect(sent).toContain(`${view}__floor(lwql_floor = `);
        expect({
          twin: await count(sent),
          reference: await count(sql),
          onlyTwin: await count(`${sent} EXCEPT ALL ${sql}`),
          onlyReference: await count(`${sql} EXCEPT ALL ${sent}`),
        }).toEqual({ twin: expected, reference: expected, onlyTwin: 0, onlyReference: 0 });
      },
    );

    /** @scenario "The keyed floored twins of evaluations and simulations return the rows each view returns for every window" */
    it.each(RUNS)(
      "keeps $view's latest version of a key whose newest version is before the bound",
      async ({ view, key, time, label }) => {
        const sql =
          `SELECT ${time} AS time, ${label} AS label FROM ${database}.${view} ` +
          `WHERE ${time} >= ${asTime(0.5)} AND ${key} = 'keyed-5'`;
        const twin = (floor: number) =>
          selectRows<{ time: string; label: string }>(
            asTenantA,
            `SELECT ${time} AS time, ${label} AS label FROM ${database}.${view}__floor(lwql_floor = ${asTime(floor)}) WHERE ${key} = 'keyed-5'`,
          );

        expect(await selectRows(asTenantA, send({ sql, moreViews: true }))).toEqual([
          { time: at(1), label: "latest" },
        ]);
        expect(await twin(2)).toEqual([{ time: at(1), label: "latest" }]);
        expect(await twin(4)).toEqual([]);
      },
    );
  });

  describe("when release_lwql_keyed_floor_more_views is off", () => {
    /** @scenario "A bounded evaluations or simulations read is sent as written when release_lwql_keyed_floor_more_views is off" */
    it.each(RUNS)(
      "sends a bounded $view read as written and returns its rows",
      async ({ view, time }) => {
        const sql = `SELECT * FROM ${database}.${view} WHERE ${time} >= ${asTime(1.5)}`;

        expect(send({ sql, moreViews: false })).toBe(sql);
        expect(await count(sql)).toBe(4);
      },
    );
  });

  describe("when coding_sessions is read through its keyed in-tuple floor", () => {
    /** @scenario "The keyed floored twin of coding_sessions returns the rows the view returns, with the flag on and off" */
    it.each(SESSION_CASES)(
      "returns the view's $expected sessions with StartedAt $op day $floor, flag on and off",
      async ({ floor, op, expected }) => {
        const sql = `SELECT * FROM ${database}.coding_sessions WHERE StartedAt ${op} ${asTime(floor)}`;
        const on = send({ sql, moreViews: true });

        expect(on).toContain("coding_sessions__floor(lwql_floor = ");
        expect(send({ sql, moreViews: false })).toBe(sql);
        expect({
          twin: await count(on),
          reference: await count(sql),
          onlyTwin: await count(`${on} EXCEPT ALL ${sql}`),
          onlyReference: await count(`${sql} EXCEPT ALL ${on}`),
        }).toEqual({ twin: expected, reference: expected, onlyTwin: 0, onlyReference: 0 });
      },
    );

    /** @scenario "The keyed floored twin of coding_sessions returns the rows the view returns, with the flag on and off" */
    it("returns a session's newest version, never the older one at or after the bound", async () => {
      const twin = (floor: number) =>
        selectRows<{ StartedAt: string; Title: string }>(
          asTenantA,
          `SELECT StartedAt, Title FROM ${database}.coding_sessions__floor(lwql_floor = ${asTime(floor)}) WHERE SessionId = 's-moved'`,
        );

      expect(await twin(0.5)).toEqual([{ StartedAt: at(1), Title: "latest" }]);
      expect(await twin(2)).toEqual([{ StartedAt: at(1), Title: "latest" }]);
      expect(await twin(4)).toEqual([]);
    });

    /** @scenario "The keyed floored twin of coding_sessions returns the rows the view returns, with the flag on and off" */
    it("gives tenant A nothing for a window only tenant B's version reaches", async () => {
      const sharedRead = `SELECT TenantId, Title FROM ${database}.coding_sessions__floor(lwql_floor = ${asTime(2)}) WHERE SessionId = '${SHARED_SESSION}'`;

      expect(await selectRows(asTenantA, sharedRead)).toEqual([]);
      expect(await selectRows(asTenantB, sharedRead)).toEqual([
        { TenantId: TENANT_B.tenantId, Title: "tenant-b" },
      ]);
    });
  });

  describe("when a twin and its view are measured over a long history", () => {
    // The key set cannot prune the outer read (a hash of the keys reaches no index), so the twin
    // is not asserted to read fewer rows: it must return the view's rows, and its rows read and
    // memory are logged beside the view's (analytics ADR-006, amendment 2026-12-11).
    /** @scenario "The keyed floored twins of evaluations, simulations and coding_sessions are measured against their views over a long history" */
    it.each([
      { view: "evaluations", time: "ScheduledAt", expected: 4 },
      { view: "simulations", time: "StartedAt", expected: 4 },
      { view: "coding_sessions", time: "StartedAt", expected: 3 },
    ])(
      "returns $view's rows from day 2 and logs what the twin reads",
      async ({ view, time, expected }) => {
        const sql = `SELECT * FROM ${database}.${view} WHERE ${time} >= ${asTime(2)}`;
        const on = send({ sql, moreViews: true });
        expect(on).toContain(`${view}__floor(lwql_floor = `);

        const asWritten = await measureQuery({ harness, client: asTenantA, query: sql });
        const twin = await measureQuery({ harness, client: asTenantA, query: on });
        console.table({ [view]: { history: HISTORY_ROWS, asWritten, twin } });

        expect(asWritten.rowsRead).toBeGreaterThanOrEqual(HISTORY_ROWS);
        expect({ twin: twin.resultRows, asWritten: asWritten.resultRows }).toEqual({
          twin: expected,
          asWritten: expected,
        });
        expect({
          onlyTwin: await count(`${on} EXCEPT ALL ${sql}`),
          onlyAsWritten: await count(`${sql} EXCEPT ALL ${on}`),
        }).toEqual({ onlyTwin: 0, onlyAsWritten: 0 });
      },
    );
  });
});
