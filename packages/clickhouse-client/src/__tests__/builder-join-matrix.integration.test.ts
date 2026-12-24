/** @vitest-environment node */

/**
 * Every chain of three inner, left and full joins, from a tenant table or from bound rows, built
 * under one tenant and under two tenants sharing trace ids, returns the rows a hand-written
 * reference returns: the same join with every side filtered to one tenant, once per tenant.
 * @see specs/clickhouse/typed-query-builder.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { ClickHouseContainer, type StartedClickHouseContainer } from "@testcontainers/clickhouse";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { boundRows } from "../builder/bound-rows.ts";
import { type ConditionOps, column, type Expression, param } from "../builder/expression.ts";
import { type ClickHouseRead, clickhouseRead } from "../builder/read.ts";
import { type ReaderScope, tenantScope } from "../builder/scope.ts";
import { type ClickHouseTable, defineClickHouseTable } from "../builder/table.ts";
import {
  TEST_CLICKHOUSE_IMAGE,
  TEST_CLICKHOUSE_TUNING,
  testClickHouseProfilePins,
} from "../clickhouse-test-endpoints.ts";
import { TENANT_IDS_SETTING } from "../identity/tenantSetting.ts";

const DATABASE = `builder_join_matrix_${process.pid}`;
const READER = `builder_join_matrix_reader_${process.pid}`;
const READER_PASSWORD = "builder-join-matrix-reader-test-login";
const A = "proj_a";
const B = "proj_b";
const POLICY =
  "has(arrayFilter(tenant -> notEmpty(tenant), " +
  `splitByChar(',', getSetting('${TENANT_IDS_SETTING}'))), TenantId)`;

const SIDE_COLUMNS = {
  TenantId: column.string(),
  TraceId: column.string(),
  Tag: column.string(),
};
const sideTable = <const Name extends string>(name: Name) =>
  defineClickHouseTable({
    name,
    tenantColumn: "TenantId",
    sortKey: ["TenantId", "TraceId"],
    columns: SIDE_COLUMNS,
  });
const w = sideTable("matrix_w");
const x = sideTable("matrix_x");
const y = sideTable("matrix_y");
const z = sideTable("matrix_z");
const STORED = [w, x, y, z].map((table) => table.$table.name);

/**
 * Trace `t<m>` is in table i of A's when bit i of m is set, and of B's when bit i of m ^ 0b0110
 * is: both tenants hold every pattern, and a shared id is matched on different sides in each.
 */
const TRACES = Array.from({ length: 16 }, (_, mask) => mask);
const ROWS = STORED.map((table, bit) =>
  TRACES.flatMap((mask) =>
    [
      { tenant: A, present: (mask >> bit) & 1 },
      { tenant: B, present: ((mask ^ 0b0110) >> bit) & 1 },
    ]
      .filter(({ present }) => present === 1)
      .map(({ tenant }) => ({
        TenantId: tenant,
        TraceId: `t${mask}`,
        Tag: `${table}:${tenant}:t${mask}`,
      })),
  ),
);
const BOUND_IDS = [...TRACES.map((mask) => `t${mask}`), "t_nowhere"];

type JoinKind = "inner" | "left" | "full";
const KINDS: readonly JoinKind[] = ["inner", "left", "full"];
const SQL_JOIN: Record<JoinKind, string> = {
  inner: "INNER JOIN",
  left: "LEFT JOIN",
  full: "FULL OUTER JOIN",
};

type Case = {
  from: "tenant" | "bound";
  kinds: readonly [JoinKind, JoinKind, JoinKind];
  /** For each join, the earlier side (0 is FROM) whose trace id its ON matches. */
  keys: readonly [0, 0 | 1, 0 | 1 | 2];
};

const CASES: Case[] = (["tenant", "bound"] as const).flatMap((from) =>
  KINDS.flatMap((first) =>
    KINDS.flatMap((second) =>
      KINDS.flatMap((third) =>
        ([0, 1] as const).flatMap((key2) =>
          ([0, 1, 2] as const).map((key3) => ({
            from,
            kinds: [first, second, third] as const,
            keys: [0, key2, key3] as const,
          })),
        ),
      ),
    ),
  ),
);

const nameOf = ({ from, kinds, keys }: Case) =>
  `${from} ${kinds.map((kind, index) => `${kind}@${keys[index]}`).join(" ")}`;

/** The refusal a case is built into, or undefined when it builds. */
function refusalFor({ from, kinds }: Case, scope: ReaderScope): string | undefined {
  // A FULL join keeps a tenant column on both sides; bound rows hold none.
  if (from === "bound" && kinds.includes("full")) return "unjoinable";
  // Under two tenants, the second join's only earlier tenant side may be unmatched.
  if (from === "bound" && scope.tenantIds.length > 1 && kinds[0] === "left") {
    return "unanchored-tenant-join";
  }
  return undefined;
}

type Sendable = {
  sql: string;
  params: Readonly<Record<string, unknown>>;
  settings: Readonly<Record<string, unknown>>;
};
type NoCtes = Record<never, never>;

/** One join of the chain: the side's trace id matched with an earlier side's. */
function joinStep<T extends string, N extends string>({
  read,
  kind,
  side,
  target,
}: {
  read: ClickHouseRead<ReaderScope, T, NoCtes, NoCtes>;
  kind: JoinKind;
  side: ClickHouseTable<N, typeof SIDE_COLUMNS>;
  target: Expression<string, T>;
}): ClickHouseRead<ReaderScope, T | N, NoCtes, NoCtes> {
  const on = ({ eq }: ConditionOps<T | N, NoCtes>) => eq(side.TraceId, target);
  if (kind === "inner") return read.innerJoin(side, on);
  if (kind === "left") return read.leftJoin(side, on);
  return read.fullJoin(side, on);
}

/** The chain from a FROM side whose trace id and label are `id` and `label`. */
function chainFrom<F extends string>({
  start,
  id,
  label,
  testCase,
}: {
  start: ClickHouseRead<ReaderScope, F, NoCtes, NoCtes>;
  id: Expression<string, F>;
  label: Expression<string, F>;
  testCase: Case;
}): Sendable {
  const [k1, k2, k3] = testCase.kinds;
  const [, key2, key3] = testCase.keys;
  const one = joinStep({ read: start, kind: k1, side: x, target: id });
  const two = joinStep({ read: one, kind: k2, side: y, target: key2 === 1 ? x.TraceId : id });
  const targets = [id, x.TraceId, y.TraceId] as const;
  const three = joinStep({ read: two, kind: k3, side: z, target: targets[key3] });
  return three.select({ w: label, x: x.Tag, y: y.Tag, z: z.Tag }).build();
}

function builtRead(testCase: Case, scope: ReaderScope): Sendable {
  if (testCase.from === "tenant") {
    const start = clickhouseRead({ scope }).from(w);
    return chainFrom({ start, id: w.TraceId, label: w.Tag, testCase });
  }
  const ids = boundRows({ name: "ids", arrays: { TraceId: param.strings(BOUND_IDS) } });
  const wanted = clickhouseRead({ scope }).from(ids).select({ TraceId: ids.TraceId }).as("wanted");
  const start = clickhouseRead({ scope }).from(wanted);
  return chainFrom({ start, id: wanted.TraceId, label: wanted.TraceId, testCase });
}

/** The same join written by hand: each side filtered to one tenant, once per tenant in scope. */
function referenceSql(testCase: Case, scope: ReaderScope): string {
  const ids = BOUND_IDS.map((id) => `'${id}'`).join(", ");
  const aliases = ["w", "x", "y", "z"];
  const perTenant = scope.tenantIds.map((tenant) => {
    const sideOf = (index: number) =>
      `(SELECT TraceId, Tag FROM ${DATABASE}.${STORED[index]} WHERE TenantId = '${tenant}')`;
    const from =
      testCase.from === "tenant"
        ? `${sideOf(0)} AS w`
        : `(SELECT arrayJoin([${ids}]) AS TraceId, TraceId AS Tag) AS w`;
    const joins = testCase.kinds.map(
      (kind, index) =>
        `${SQL_JOIN[kind]} ${sideOf(index + 1)} AS ${aliases[index + 1]} ` +
        `ON ${aliases[index + 1]}.TraceId = ${aliases[testCase.keys[index] ?? 0]}.TraceId`,
    );
    return `SELECT w.Tag AS w, x.Tag AS x, y.Tag AS y, z.Tag AS z FROM ${from} ${joins.join(" ")}`;
  });
  return perTenant.join(" UNION ALL ");
}

let container: StartedClickHouseContainer | undefined;
let admin: ClickHouseClient;
let reader: ClickHouseClient;

const textOf = (rows: Record<string, unknown>[]) =>
  rows.map((row) => ["w", "x", "y", "z"].map((key) => String(row[key])).join("|")).toSorted();

async function builtRows(statement: Sendable): Promise<string[]> {
  const result = await reader.query({
    query: statement.sql,
    query_params: { ...statement.params },
    clickhouse_settings: statement.settings as Record<string, string | number>,
    format: "JSONEachRow",
  });
  return textOf(await result.json<Record<string, unknown>>());
}

async function referenceRows(sql: string): Promise<string[]> {
  const result = await admin.query({ query: sql, format: "JSONEachRow" });
  return textOf(await result.json<Record<string, unknown>>());
}

function refusalOf(build: () => unknown): string | undefined {
  try {
    build();
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "violation" in error) {
      const { violation } = error;
      if (typeof violation === "object" && violation !== null && "kind" in violation) {
        return String(violation.kind);
      }
    }
    throw error;
  }
  return undefined;
}

const SCOPES = [
  { label: "one tenant", scope: tenantScope.single({ tenantId: A }) },
  { label: "two tenants sharing trace ids", scope: tenantScope.set({ tenantIds: [A, B] }) },
];

describe("given every three-deep chain of inner, left and full joins on ClickHouse 26.8", () => {
  beforeAll(async () => {
    const pins = testClickHouseProfilePins();
    container = await new ClickHouseContainer(TEST_CLICKHOUSE_IMAGE)
      .withName(`builder-join-matrix-${process.pid}-ch`)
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
    for (const query of [
      `CREATE DATABASE IF NOT EXISTS ${DATABASE}`,
      ...STORED.map(
        (table) =>
          `CREATE TABLE ${DATABASE}.${table} (TenantId String, TraceId String, Tag String)
             ENGINE = MergeTree ORDER BY (TenantId, TraceId)`,
      ),
      `CREATE USER ${READER} IDENTIFIED WITH plaintext_password BY '${READER_PASSWORD}'`,
      `CREATE SETTINGS PROFILE ${READER}_profile SETTINGS ${TENANT_IDS_SETTING} = '' TO ${READER}`,
      `GRANT SELECT ON ${DATABASE}.* TO ${READER}`,
      ...STORED.map(
        (table) =>
          `CREATE ROW POLICY ${READER}_${table} ON ${DATABASE}.${table} USING ${POLICY} TO ${READER}`,
      ),
    ]) {
      await admin.command({ query });
    }
    for (const [index, table] of STORED.entries()) {
      await admin.insert({
        table: `${DATABASE}.${table}`,
        values: [...(ROWS[index] ?? [])],
        format: "JSONEachRow",
      });
    }
    reader = createClient({ url, username: READER, password: READER_PASSWORD, database: DATABASE });
  }, 300_000);

  afterAll(async () => {
    await reader?.close();
    await admin?.close();
    await container?.stop();
  }, 60_000);

  describe.each(SCOPES)("when built under $label", ({ scope }) => {
    const named = CASES.map((each) => ({
      name: nameOf(each),
      testCase: each,
      refusal: refusalFor(each, scope),
    }));

    /** @scenario "Every chain of three joins returns the rows of a reference joined one tenant at a time" */
    it.each(named.filter((each) => each.refusal === undefined))("$name", async ({ testCase }) => {
      const expected = await referenceRows(referenceSql(testCase, scope));

      expect(expected.length).toBeGreaterThan(0);
      expect(await builtRows(builtRead(testCase, scope))).toEqual(expected);
    });

    /** @scenario "Every chain of three joins returns the rows of a reference joined one tenant at a time" */
    it.each(named.filter((each) => each.refusal !== undefined))(
      "$name is refused with $refusal",
      ({ testCase, refusal }) => {
        expect(refusalOf(() => builtRead(testCase, scope))).toBe(refusal);
      },
    );
  });
});
