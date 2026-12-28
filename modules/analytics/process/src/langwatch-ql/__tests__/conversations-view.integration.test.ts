/**
 * The `conversations` view on a real ClickHouse: one row per conversation of trace_analytics,
 * keyed by its latest trace, read by a page pass that names the conversations it ends.
 * @see specs/lwql/conversations-view.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../__tests__/migrated-clickhouse.harness.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { scopeLangWatchQL } from "../../rules/langwatch-ql-query-scope.rules.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLPassRunService } from "../../services/langwatch-ql-pass-run.service.ts";

const TENANT = "tenant-conversations";
const WINDOW_FROM = "2026-08-01 00:00:00.000";
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "conversations");

/** One version of one trace_analytics row; a later `updatedAt` is a newer version. */
type Row = {
  traceId: string;
  conversationId: string | null;
  occurredAt: string;
  updatedAt: string;
  userId?: string;
  models?: string[];
  hasError?: boolean;
  origin?: string;
};

const ROWS: Row[] = [
  // c1: a0 before the window, a1 and a2 inside it, a2 written three times, a3 the latest.
  {
    traceId: "a0",
    conversationId: "c1",
    occurredAt: "2026-07-20 10:00:00",
    updatedAt: "2026-07-20 10:00:01",
  },
  {
    traceId: "a1",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:00:00",
    updatedAt: "2026-08-02 10:00:01",
    userId: "u-old",
    origin: "simulation",
  },
  {
    traceId: "a2",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:05:00",
    updatedAt: "2026-08-02 10:05:01",
    models: ["gpt-5"],
  },
  {
    traceId: "a2",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:05:00",
    updatedAt: "2026-08-02 10:05:02",
    models: ["gpt-5"],
  },
  {
    traceId: "a2",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:05:00",
    updatedAt: "2026-08-02 10:05:03",
    models: ["gpt-5", "claude"],
    hasError: true,
  },
  {
    traceId: "a3",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:10:00",
    updatedAt: "2026-08-02 10:10:01",
    userId: "u-new",
  },
  // The latest trace again, once its origin is known.
  {
    traceId: "a3",
    conversationId: "c1",
    occurredAt: "2026-08-02 10:10:00",
    updatedAt: "2026-08-02 10:15:00",
    userId: "u-new",
    origin: "application",
  },
  // c2: two traces, nothing errored.
  {
    traceId: "b1",
    conversationId: "c2",
    occurredAt: "2026-08-03 09:00:00",
    updatedAt: "2026-08-03 09:00:01",
    origin: "simulation",
  },
  {
    traceId: "b2",
    conversationId: "c2",
    occurredAt: "2026-08-03 09:30:00",
    updatedAt: "2026-08-03 09:30:01",
  },
  // No conversation: a NULL and an empty id are both left out.
  {
    traceId: "n1",
    conversationId: null,
    occurredAt: "2026-08-03 11:00:00",
    updatedAt: "2026-08-03 11:00:01",
  },
  {
    traceId: "n2",
    conversationId: "",
    occurredAt: "2026-08-03 11:05:00",
    updatedAt: "2026-08-03 11:05:01",
  },
];

const STATEMENT = (database: string) =>
  "SELECT TraceId, ConversationId, TraceCount, FirstTraceAt, LastTraceAt, UserId, Models, HasError " +
  `FROM ${database}.conversations WHERE TraceCount >= 2`;

interface ConversationRow {
  TraceId: string;
  ConversationId: string;
  TraceCount: number;
  FirstTraceAt: string;
  LastTraceAt: string;
  UserId: string | null;
  Models: string[];
  HasError: boolean;
}

describe("given trace_analytics rows for two conversations and two traces without one", () => {
  let ch: ClickHouseClient;
  let database: string;

  beforeAll(async () => {
    const migrated = await startMigratedClickHouse();
    ch = migrated.client;
    database = `${migrated.database}_conversations_view`;
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
    await ch.command({ query: `CREATE DATABASE ${database}` });
    for (const table of ["trace_analytics", "trace_removals"]) {
      await ch.command({
        query: `CREATE TABLE ${database}.${table} AS ${migrated.database}.${table}`,
      });
      // Every version stays its own row, as it does between merges.
      await ch.command({ query: `SYSTEM STOP MERGES ${database}.${table}` });
    }
    const setup = LangWatchQLViewProvisioningService.create().setupStatements({
      names: {
        database,
        restrictedUser: "unused",
        settingsProfile: "unused",
        keyMapTable: "unused",
        tenantSetting: "custom_unused",
      },
      sourceDatabase: database,
      views: VIEWS,
      dedup: SHIPPED_LWQL_DEDUP,
    });
    for (const query of setup) await ch.command({ query });
    for (const row of ROWS) {
      await ch.insert({
        table: `${database}.trace_analytics`,
        values: [
          {
            TenantId: TENANT,
            TraceId: row.traceId,
            Version: "1",
            OccurredAt: row.occurredAt,
            CreatedAt: row.occurredAt,
            UpdatedAt: row.updatedAt,
            ConversationId: row.conversationId,
            UserId: row.userId ?? null,
            Models: row.models ?? [],
            Labels: [],
            HasError: row.hasError ?? false,
            Origin: row.origin ?? "",
          },
        ],
        format: "JSONEachRow",
      });
    }
  }, 120_000);

  afterAll(async () => {
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  });

  /** A page pass as the service runs it, floored as the executor floors it; what it sent too. */
  async function runPage({
    traceIds,
    conversationIds,
    windowFromMs,
  }: {
    traceIds: string[];
    conversationIds: string[];
    windowFromMs?: number;
  }) {
    const written = STATEMENT(database);
    const sql =
      windowFromMs === undefined
        ? written
        : scopeLangWatchQL({
            sql: written,
            database,
            views: VIEWS,
            memberWindows: [{ projectId: TENANT, from: windowFromMs }],
            projectIds: [TENANT],
          });
    const sent: { sql: string; parameters: Record<string, unknown> }[] = [];
    const result = await LangWatchQLPassRunService.create().run({
      sql,
      pass: { kind: "page", traceIds, conversationIds },
      database,
      views: VIEWS,
      query: async (composed) => {
        const floored = floorLangWatchQLDedup({ sql: composed.sql, database, views: VIEWS });
        sent.push({ sql: floored, parameters: { ...composed.parameters } });
        const response = await ch.query({
          query: floored,
          query_params: { ...composed.parameters },
          format: "JSONEachRow",
        });
        return { rows: await response.json<ConversationRow>() };
      },
    });
    return { rows: result.rows, sent };
  }

  async function explain({
    kind,
    sql,
    parameters,
  }: {
    kind: string;
    sql: string;
    parameters: Record<string, unknown>;
  }): Promise<string> {
    const response = await ch.query({
      query: `EXPLAIN ${kind} ${sql}`,
      query_params: parameters,
      format: "TabSeparatedRaw",
    });
    return response.text();
  }

  describe("when a page pass names each conversation's latest trace", () => {
    /** @scenario "conversations holds one row per conversation of trace_analytics" */
    it("returns one row per conversation, keyed by its latest trace, versions counted once", async () => {
      const { rows } = await runPage({ traceIds: ["a3", "b2"], conversationIds: ["c1", "c2"] });

      expect(rows).toEqual([
        {
          TraceId: "a3",
          ConversationId: "c1",
          TraceCount: 4,
          FirstTraceAt: "2026-07-20 10:00:00.000",
          LastTraceAt: "2026-08-02 10:10:00.000",
          UserId: "u-new",
          Models: ["claude", "gpt-5"],
          HasError: true,
        },
        {
          TraceId: "b2",
          ConversationId: "c2",
          TraceCount: 2,
          FirstTraceAt: "2026-08-03 09:00:00.000",
          LastTraceAt: "2026-08-03 09:30:00.000",
          UserId: null,
          Models: [],
          HasError: false,
        },
      ]);
    });
  });

  describe("when a conversation's traces have different origins", () => {
    /** @scenario "A conversation has the origin of its latest trace" */
    it("reads the latest trace's origin by its newest version, and empty while it has none", async () => {
      const response = await ch.query({
        query: `SELECT ConversationId, Origin FROM ${database}.conversations ORDER BY ConversationId`,
        format: "JSONEachRow",
      });

      expect(await response.json()).toEqual([
        { ConversationId: "c1", Origin: "application" },
        { ConversationId: "c2", Origin: "" },
      ]);
    });
  });

  describe("when the conversation resumed after the trace the pass names", () => {
    /** @scenario "A resumed conversation's old end trace returns no row" */
    it("returns no row for the stale end trace", async () => {
      const { rows } = await runPage({ traceIds: ["a2"], conversationIds: ["c1"] });

      expect(rows).toEqual([]);
    });
  });

  describe("when the traces carry no conversation id", () => {
    /** @scenario "A trace without a conversation id is left out" */
    it("returns no row for a NULL or an empty conversation id", async () => {
      const response = await ch.query({
        query: `SELECT ConversationId FROM ${database}.conversations ORDER BY ConversationId`,
        format: "JSONEachRow",
      });

      expect(await response.json()).toEqual([{ ConversationId: "c1" }, { ConversationId: "c2" }]);
    });
  });

  describe("when the pass reads inside a window", () => {
    const windowFromMs = Date.parse(`${WINDOW_FROM.replace(" ", "T")}Z`);

    /** @scenario "A window on LastTraceAt prunes trace_analytics before the grouping" */
    it("reads the floored twin and counts only the traces inside the window", async () => {
      const { rows, sent } = await runPage({
        traceIds: ["a3"],
        conversationIds: ["c1"],
        windowFromMs,
      });

      expect(sent[0]?.sql).toContain(`${database}.conversations__floor(lwql_floor = `);
      expect(rows).toMatchObject([
        { TraceId: "a3", TraceCount: 3, FirstTraceAt: "2026-08-02 10:00:00.000" },
      ]);
    });

    /** @scenario "A window on LastTraceAt prunes trace_analytics before the grouping" */
    /** @scenario "A page given conversations restricts the statement by their ids too" */
    it("bounds OccurredAt in the primary key and filters ConversationId at the read", async () => {
      const { sent } = await runPage({ traceIds: ["a3"], conversationIds: ["c1"], windowFromMs });
      const [query] = sent;
      if (!query) throw new Error("the pass sent no query");

      const indexes = await explain({ kind: "indexes = 1", ...query });
      const actions = await explain({ kind: "actions = 1", ...query });
      // Anchored on step names: releases differ in key order, column prefixes and how IN prints.
      const grouping = actions.slice(actions.indexOf("Aggregating"));
      const belowGrouping = grouping.slice(0, grouping.indexOf("ReadFromMergeTree"));

      expect(grouping).toContain("ReadFromMergeTree");
      expect(indexes).toMatch(/PrimaryKey[\s\S]*Condition: [^\n]*OccurredAt in \[/);
      expect(belowGrouping).toMatch(
        /Filter column: [^\n]*(ConversationId IN \('c1'\)|in\([\w.]*ConversationId, )/,
      );
    });
  });
});
