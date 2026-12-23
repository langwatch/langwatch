/** @vitest-environment node */

/**
 * Built joins on a throwaway ClickHouse 26.8, sent as a reader whose row policy reads the tenant
 * setting: an outer filter never narrows a side a LEFT or FULL join fills with defaults, and under
 * a scope of two tenants sharing trace ids no row pairs one tenant's side with the other's.
 * @see specs/clickhouse/typed-query-builder.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { ClickHouseContainer, type StartedClickHouseContainer } from "@testcontainers/clickhouse";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { boundRows } from "../builder/bound-rows.ts";
import { column, param } from "../builder/expression.ts";
import { clickhouseRead } from "../builder/read.ts";
import { tenantScope } from "../builder/scope.ts";
import { defineClickHouseTable } from "../builder/table.ts";
import {
  TEST_CLICKHOUSE_IMAGE,
  TEST_CLICKHOUSE_TUNING,
  testClickHouseProfilePins,
} from "../clickhouse-test-endpoints.ts";
import { TENANT_IDS_SETTING } from "../identity/tenantSetting.ts";

const DATABASE = `builder_joins_${process.pid}`;
const READER = `builder_joins_reader_${process.pid}`;
const READER_PASSWORD = "builder-joins-reader-test-login";
const A = "proj_a";
const B = "proj_b";
const EVERY_TENANT = [A, B].join(",");
const NOW = 1_800_020_000_000;
const POLICY =
  "has(arrayFilter(tenant -> notEmpty(tenant), " +
  `splitByChar(',', getSetting('${TENANT_IDS_SETTING}'))), TenantId)`;

const at = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

const summaries = defineClickHouseTable({
  name: "trace_summaries",
  tenantColumn: "TenantId",
  timeColumn: "OccurredAt",
  versionColumn: "UpdatedAt",
  sortKey: ["TenantId", "TraceId"],
  columns: {
    TenantId: column.string(),
    TraceId: column.string(),
    OccurredAt: column.dateTime64({ precision: 3 }),
    UpdatedAt: column.dateTime64({ precision: 3 }),
  },
});

const evaluations = defineClickHouseTable({
  name: "evaluation_runs",
  tenantColumn: "TenantId",
  timeColumn: "ScheduledAt",
  versionColumn: "UpdatedAt",
  sortKey: ["TenantId", "EvaluationId"],
  columns: {
    TenantId: column.string(),
    EvaluationId: column.string(),
    TraceId: column.string(),
    ScheduledAt: column.dateTime64({ precision: 3 }),
    UpdatedAt: column.dateTime64({ precision: 3 }),
  },
});

const spans = defineClickHouseTable({
  name: "stored_spans",
  tenantColumn: "TenantId",
  timeColumn: "StartTime",
  sortKey: ["TenantId", "TraceId", "SpanId"],
  columns: {
    TenantId: column.string(),
    TraceId: column.string(),
    SpanId: column.string(),
    StartTime: column.dateTime64({ precision: 9 }),
  },
});

/** A's t1 has an evaluation, t2 none; e9 evaluates t9, a span with no summary. B shares t0, t1. */
const SUMMARIES = [
  [A, "t0"],
  [A, "t1"],
  [A, "t2"],
  [B, "t0"],
  [B, "t1"],
].map(([TenantId, TraceId]) => ({
  TenantId,
  TraceId,
  OccurredAt: at(NOW),
  UpdatedAt: at(NOW),
}));

/** e1's latest version is scheduled an hour after its first, past the bound a test reads under. */
const EVALUATIONS = [
  { id: "e1", trace: "t1", scheduled: NOW, updated: NOW },
  { id: "e1", trace: "t1", scheduled: NOW + 3_600_000, updated: NOW + 1000 },
  { id: "e9", trace: "t9", scheduled: NOW, updated: NOW },
].map(({ id, trace, scheduled, updated }) => ({
  TenantId: A,
  EvaluationId: id,
  TraceId: trace,
  ScheduledAt: at(scheduled),
  UpdatedAt: at(updated),
}));

const SPANS = [
  { TenantId: A, TraceId: "t0", SpanId: "a0", StartTime: at(NOW) },
  { TenantId: B, TraceId: "t0", SpanId: "b0", StartTime: at(NOW) },
  { TenantId: B, TraceId: "t1", SpanId: "b1", StartTime: at(NOW) },
  { TenantId: A, TraceId: "t9", SpanId: "a9", StartTime: at(NOW) },
];

let container: StartedClickHouseContainer | undefined;
let admin: ClickHouseClient;
let reader: ClickHouseClient;

type Sendable = {
  sql: string;
  params: Readonly<Record<string, unknown>>;
  settings: Readonly<Record<string, unknown>>;
};

/** The rows a statement returns as the reader, as sorted `value|value` text. */
async function rowsOf({
  statement,
  tenants,
}: {
  statement: Sendable;
  /** Overrides the statement's tenant setting, to show the text predicate holds alone. */
  tenants?: string;
}): Promise<string[]> {
  const settings = {
    ...statement.settings,
    ...(tenants === undefined ? {} : { [TENANT_IDS_SETTING]: tenants }),
  };
  const result = await reader.query({
    query: statement.sql,
    query_params: { ...statement.params },
    clickhouse_settings: settings as Record<string, string | number>,
    format: "JSONEachRow",
  });
  const rows = await result.json<Record<string, unknown>>();
  return rows.map((row) => Object.values(row).map(String).join("|")).toSorted();
}

const single = tenantScope.single({ tenantId: A });
const both = tenantScope.set({ tenantIds: [A, B] });

describe("given built joins sent as a reader under a row policy on ClickHouse 26.8", () => {
  beforeAll(async () => {
    const pins = testClickHouseProfilePins();
    container = await new ClickHouseContainer(TEST_CLICKHOUSE_IMAGE)
      .withName(`builder-joins-${process.pid}-ch`)
      .withResourcesQuota({ memory: 3 })
      .withEnvironment({ CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: "1" })
      .withCopyContentToContainer([TEST_CLICKHOUSE_TUNING, pins.file])
      .withStartupTimeout(120_000)
      .start();
    const url = container.getHttpUrl();
    admin = createClient({
      url,
      username: container.getUsername(),
      password: container.getPassword(),
    });
    const tables = ["trace_summaries", "evaluation_runs", "stored_spans"];
    for (const query of [
      `CREATE DATABASE IF NOT EXISTS ${DATABASE}`,
      `CREATE TABLE ${DATABASE}.trace_summaries (TenantId String, TraceId String,
         OccurredAt DateTime64(3), UpdatedAt DateTime64(3))
         ENGINE = ReplacingMergeTree(UpdatedAt) ORDER BY (TenantId, TraceId)`,
      `CREATE TABLE ${DATABASE}.evaluation_runs (TenantId String, EvaluationId String,
         TraceId String, ScheduledAt DateTime64(3), UpdatedAt DateTime64(3))
         ENGINE = ReplacingMergeTree(UpdatedAt) ORDER BY (TenantId, EvaluationId)`,
      `CREATE TABLE ${DATABASE}.stored_spans (TenantId String, TraceId String, SpanId String,
         StartTime DateTime64(9)) ENGINE = MergeTree ORDER BY (TenantId, TraceId, SpanId)`,
      `CREATE USER ${READER} IDENTIFIED WITH plaintext_password BY '${READER_PASSWORD}'`,
      `CREATE SETTINGS PROFILE ${READER}_profile SETTINGS ${TENANT_IDS_SETTING} = '' TO ${READER}`,
      `GRANT SELECT ON ${DATABASE}.* TO ${READER}`,
      ...tables.map(
        (table) =>
          `CREATE ROW POLICY ${READER}_${table} ON ${DATABASE}.${table} USING ${POLICY} TO ${READER}`,
      ),
      ...tables.map((table) => `SYSTEM STOP MERGES ${DATABASE}.${table}`),
    ]) {
      await admin.command({ query });
    }
    for (const [table, values] of [
      ["trace_summaries", SUMMARIES],
      ["evaluation_runs", EVALUATIONS],
      ["stored_spans", SPANS],
    ] as const) {
      await admin.insert({
        table: `${DATABASE}.${table}`,
        values: [...values],
        format: "JSONEachRow",
        clickhouse_settings: { optimize_on_insert: 0 },
      });
    }
    reader = createClient({ url, username: READER, password: READER_PASSWORD, database: DATABASE });
  }, 300_000);

  afterAll(async () => {
    await reader?.close();
    await admin?.close();
    await container?.stop();
  }, 60_000);

  describe("when a LEFT join's latest-version side is filtered to its unmatched rows", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("returns only the traces with no evaluation", async () => {
      const built = clickhouseRead({ scope: single })
        .from(summaries)
        .leftJoin(evaluations, ({ eq }) => eq(evaluations.TraceId, summaries.TraceId), {
          latestVersion: true,
        })
        .select({ TraceId: summaries.TraceId })
        .where(({ eq }) => eq(evaluations.EvaluationId, ""))
        .build();

      expect(await rowsOf({ statement: built })).toEqual(["t0", "t2"]);
      expect(await rowsOf({ statement: built, tenants: EVERY_TENANT })).toEqual(["t0", "t2"]);
    });
  });

  describe("when a LEFT join's latest-version side is bounded above on its time column", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("drops the trace whose latest evaluation is past the bound", async () => {
      const built = clickhouseRead({ scope: single })
        .from(summaries)
        .leftJoin(evaluations, ({ eq }) => eq(evaluations.TraceId, summaries.TraceId), {
          latestVersion: true,
        })
        .select({ TraceId: summaries.TraceId })
        .where(({ lt }) => lt(evaluations.ScheduledAt, param.epochMs(NOW + 60_000)))
        .build();

      expect(await rowsOf({ statement: built })).toEqual(["t0", "t2"]);
    });
  });

  describe("when a FULL join's FROM side is filtered to its unmatched rows", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("returns only the evaluations of a trace with no summary", async () => {
      const built = clickhouseRead({ scope: single })
        .from(summaries)
        .fullJoin(evaluations, ({ eq }) => eq(evaluations.TraceId, summaries.TraceId))
        .latestVersion()
        .select({ EvaluationId: evaluations.EvaluationId })
        .where(({ eq }) => eq(summaries.TraceId, ""))
        .build();

      expect(await rowsOf({ statement: built })).toEqual(["e9"]);
    });
  });

  describe("when bound trace ids are joined to two tenant tables under two tenants", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("never pairs one tenant's summary with the other tenant's span", async () => {
      const ids = boundRows({ name: "ids", arrays: { TraceId: param.strings(["t0", "t1"]) } });
      const wanted = clickhouseRead({ scope: both })
        .from(ids)
        .select({ TraceId: ids.TraceId })
        .as("wanted");
      const built = clickhouseRead({ scope: both })
        .from(wanted)
        .innerJoin(summaries, ({ eq }) => eq(summaries.TraceId, wanted.TraceId))
        .innerJoin(spans, ({ eq }) => eq(spans.TraceId, wanted.TraceId))
        .select({
          summaryTenant: summaries.TenantId,
          spanTenant: spans.TenantId,
          SpanId: spans.SpanId,
        })
        .build();
      const expected = [`${A}|${A}|a0`, `${B}|${B}|b0`, `${B}|${B}|b1`];

      expect(await rowsOf({ statement: built })).toEqual(expected);
      expect(await rowsOf({ statement: built, tenants: EVERY_TENANT })).toEqual(expected);
    });
  });

  describe("when two tenant tables are joined under a scope of two tenants sharing trace ids", () => {
    /** @scenario "Built joins keep tenants apart under a scope of two tenants on 26.8" */
    it("pairs each summary with its own tenant's spans in an inner join", async () => {
      const built = clickhouseRead({ scope: both })
        .from(summaries)
        .innerJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
        .select({ summaryTenant: summaries.TenantId, spanTenant: spans.TenantId })
        .build();
      const expected = [`${A}|${A}`, `${B}|${B}`, `${B}|${B}`];

      expect(await rowsOf({ statement: built })).toEqual(expected);
      expect(await rowsOf({ statement: built, tenants: EVERY_TENANT })).toEqual(expected);
    });

    /** @scenario "Built joins keep tenants apart under a scope of two tenants on 26.8" */
    it("pairs each summary with its own tenant's spans in a full join, the rest unmatched", async () => {
      const built = clickhouseRead({ scope: both })
        .from(summaries)
        .fullJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
        .select({
          summaryTenant: summaries.TenantId,
          TraceId: summaries.TraceId,
          spanTenant: spans.TenantId,
        })
        .build();
      // A's t1 and t2 have no span of A's: B's t1 span never stands in for one.
      const expected = [
        `${A}|t0|${A}`,
        `${A}|t1|`,
        `${A}|t2|`,
        `${B}|t0|${B}`,
        `${B}|t1|${B}`,
        `||${A}`,
      ];

      expect(await rowsOf({ statement: built })).toEqual(expected);
      expect(await rowsOf({ statement: built, tenants: EVERY_TENANT })).toEqual(expected);
    });
  });
  describe("when bound trace ids are LEFT joined to summaries and then to spans under one tenant", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("keeps the span of an id with a span but no summary", async () => {
      // A's t0 has a summary and a span, t2 a summary only, t9 a span only.
      const ids = boundRows({
        name: "ids",
        arrays: { TraceId: param.strings(["t0", "t2", "t9"]) },
      });
      const wanted = clickhouseRead({ scope: single })
        .from(ids)
        .select({ TraceId: ids.TraceId })
        .as("wanted");
      const built = clickhouseRead({ scope: single })
        .from(wanted)
        .leftJoin(summaries, ({ eq }) => eq(summaries.TraceId, wanted.TraceId))
        .leftJoin(spans, ({ eq }) => eq(spans.TraceId, wanted.TraceId))
        .select({ TraceId: wanted.TraceId, summary: summaries.TraceId, SpanId: spans.SpanId })
        .build();

      expect(await rowsOf({ statement: built })).toEqual(["t0|t0|a0", "t2|t2|", "t9||a9"]);
    });
  });

  describe("when a FULL join's second side alone holds a row that a later LEFT join matches", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("keeps the later side on the row only the second side has", async () => {
      const built = clickhouseRead({ scope: both })
        .from(summaries)
        .fullJoin(evaluations, ({ eq }) => eq(evaluations.TraceId, summaries.TraceId))
        .leftJoin(spans, ({ eq }) => eq(spans.TraceId, evaluations.TraceId))
        .select({ EvaluationId: evaluations.EvaluationId, SpanId: spans.SpanId })
        .where(({ eq }) => eq(summaries.TraceId, ""))
        .build();

      expect(await rowsOf({ statement: built })).toEqual(["e9|a9"]);
      expect(await rowsOf({ statement: built, tenants: EVERY_TENANT })).toEqual(["e9|a9"]);
    });
  });
});
