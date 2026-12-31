/**
 * What a pass wraps around the caller's statement, how it pages, and how it
 * samples. Every case holds the caller's text inside the wrapper character for
 * character. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER,
  LWQL_HYDRATION_TRACE_IDS_PARAMETER,
  LWQL_PASS_AFTER_SPAN_PARAMETER,
  LWQL_PASS_AFTER_TRACE_PARAMETER,
  LWQL_PASS_NEWEST_SINCE_PARAMETER,
  LWQL_PASS_NEWEST_UNTIL_PARAMETER,
  LWQL_PASS_SAMPLE_BUCKET_PARAMETER,
  type LangWatchQLPass,
  type LangWatchQLPassKeyColumn,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  langWatchQLPassKeysOfTracesSql,
  langWatchQLPassRowIdsSql,
  langWatchQLPassSql,
  LWQL_PASS_TRACE_IDS_PARAMETER,
  readsKeysByTraceIds,
} from "../langwatch-ql-pass-sql.rules.ts";

const SQL = `SELECT ConversationId, eval(conversation_bounded(ConversationId, 8000, ''), 'annoyed') AS annoyed
FROM analytics.trace_metrics
WHERE OccurredAt >= subtractDays(now(), 7)
GROUP BY ConversationId`;

const SPAN_SQL = `SELECT TraceId, SpanId, eval(llm_messages_span(TraceId, SpanId), 'refused') AS refused
FROM analytics.spans
WHERE StartTime >= subtractDays(now(), 7)`;

const keyPass = ({
  keyColumns,
  after,
  sql = SQL,
}: {
  keyColumns: readonly LangWatchQLPassKeyColumn[];
  after?: { traceId: string; spanId: string | null };
  sql?: string;
}) =>
  langWatchQLPassSql({
    sql,
    pass: { kind: "keys", keyColumns, limit: 501, ...(after ? { after } : {}) },
  });

const sampleKeys = (keyColumns: readonly LangWatchQLPassKeyColumn[]) =>
  langWatchQLPassSql({ sql: SQL, pass: { kind: "sample", keyColumns, limit: 50, buckets: 7 } });

describe("given a caller's statement", () => {
  describe("when the probe is composed", () => {
    /** @scenario "The missing-column check runs the statement for no rows at all" */
    it("asks for no rows at all, around the caller's own text", () => {
      expect(langWatchQLPassSql({ sql: SQL, pass: { kind: "probe" } })).toEqual({
        sql: `SELECT * FROM (\n${SQL}\n) AS q LIMIT 0`,
        parameters: {},
      });
    });
  });

  describe("when the key pass is composed", () => {
    /** @scenario "Pass one selects the keys and nothing else" */
    it("selects the trace id and the key columns the statement projects", () => {
      const { sql } = keyPass({ keyColumns: ["ThreadId", "OccurredAt"] });

      expect(sql).toContain(
        "SELECT q.TraceId AS TraceId, q.ThreadId AS ThreadId, q.OccurredAt AS OccurredAt",
      );
      expect(sql).not.toContain("SpanId");
    });

    /** @scenario "Pass one selects the keys and nothing else" */
    it("keeps the caller's own text unchanged inside it", () => {
      expect(keyPass({ keyColumns: [] }).sql).toContain(SQL);
    });

    it("orders by the trace id and bounds the page", () => {
      const { sql } = keyPass({ keyColumns: [] });

      expect(sql).toContain("ORDER BY q.TraceId\nLIMIT 501");
    });

    it("carries no cursor on the first page", () => {
      const pass = keyPass({ keyColumns: [] });

      expect(pass.sql).not.toContain(LWQL_PASS_AFTER_TRACE_PARAMETER);
      expect(pass.parameters).toEqual({});
    });

    it("starts after the previous page's last id on a later page", () => {
      const pass = keyPass({ keyColumns: [], after: { traceId: "t0", spanId: null } });

      expect(pass.sql).toContain(`WHERE q.TraceId > {${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`);
      expect(pass.parameters).toEqual({ [LWQL_PASS_AFTER_TRACE_PARAMETER]: "t0" });
    });
  });

  describe("when the page pass is composed", () => {
    /** @scenario "A page binds its own trace ids into the statement" */
    it("returns only the page's own trace ids, around the caller's own text", () => {
      const pass = langWatchQLPassSql({ sql: SQL, pass: { kind: "page", traceIds: ["t1", "t2"] } });

      expect(pass.sql).toContain(SQL);
      expect(pass.sql).toContain("SELECT * FROM (");
      expect(pass.sql).toContain(
        `WHERE q.TraceId IN ({${LWQL_HYDRATION_TRACE_IDS_PARAMETER}:Array(String)})`,
      );
      expect(pass.parameters).toEqual({ [LWQL_HYDRATION_TRACE_IDS_PARAMETER]: ["t1", "t2"] });
    });
  });
});

describe("given a statement that projects a span id", () => {
  describe("when the first page's key pass is composed", () => {
    /** @scenario "A statement with one row per span pages by the trace and the span" */
    it("orders by the trace and the span together", () => {
      const { sql } = keyPass({ keyColumns: ["SpanId"], sql: SPAN_SQL });

      expect(sql).toContain("ORDER BY (q.TraceId, q.SpanId)");
      expect(sql).toContain(SPAN_SQL);
      expect(sql).not.toContain("WHERE (q.TraceId");
    });
  });

  describe("when a later page's key pass is composed", () => {
    /** @scenario "A statement with one row per span pages by the trace and the span" */
    it("compares the pair against both halves of the cursor", () => {
      const pass = keyPass({
        keyColumns: ["SpanId"],
        after: { traceId: "t0", spanId: "s0" },
        sql: SPAN_SQL,
      });

      expect(pass.sql).toContain(
        `WHERE (q.TraceId, q.SpanId) > ({${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}, {${LWQL_PASS_AFTER_SPAN_PARAMETER}:String})`,
      );
      expect(pass.parameters).toEqual({
        [LWQL_PASS_AFTER_TRACE_PARAMETER]: "t0",
        [LWQL_PASS_AFTER_SPAN_PARAMETER]: "s0",
      });
    });
  });

  describe("when the statement projects no span id", () => {
    /** @scenario "A statement with one row per span pages by the trace and the span" */
    it("compares the trace alone, so no span parameter is bound", () => {
      const pass = keyPass({
        keyColumns: ["ThreadId"],
        after: { traceId: "t0", spanId: "s0" },
        sql: SPAN_SQL,
      });

      expect(pass.sql).toContain(`WHERE k.TraceId > {${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`);
      expect(pass.sql).not.toContain(LWQL_PASS_AFTER_SPAN_PARAMETER);
      expect(pass.parameters).toEqual({ [LWQL_PASS_AFTER_TRACE_PARAMETER]: "t0" });
    });
  });
});

describe("given a run about to learn its size", () => {
  describe("when the count is composed", () => {
    /** @scenario "The run's total comes from a count rather than from every key" */
    it("counts inside the database, bounded one past the limit", () => {
      const { sql } = langWatchQLPassSql({ sql: SPAN_SQL, pass: { kind: "count", limit: 10_001 } });

      expect(sql).toContain("SELECT count() AS total");
      expect(sql).toContain("LIMIT 10001");
      expect(sql).toContain(SPAN_SQL);
    });
  });
});

describe("given a selection to sample", () => {
  describe("when the sample statement is composed", () => {
    /** @scenario "The sampled rows are spread across the selection, not taken from its start" */
    it("draws its rows from across the whole selection by a bound bucket count", () => {
      const pass = sampleKeys(["ThreadId"]);

      expect(pass.sql).toContain(
        `WHERE cityHash64(k.TraceId) % {${LWQL_PASS_SAMPLE_BUCKET_PARAMETER}:UInt64} = 0`,
      );
      expect(pass.sql).toContain("LIMIT 50");
      expect(pass.sql).toContain(SQL);
      expect(pass.parameters).toEqual({ [LWQL_PASS_SAMPLE_BUCKET_PARAMETER]: 7 });
    });

    it("projects only the key columns the statement offers", () => {
      const { sql } = sampleKeys(["ThreadId"]);

      expect(sql).toContain("q.TraceId AS TraceId, q.ThreadId AS ThreadId");
      expect(sql).not.toContain("SpanId");
    });

    /** @scenario "A sample over spans is spread over spans, not over whole traces" */
    it("hashes the trace and span pair when the rows are spans", () => {
      const { sql } = sampleKeys(["SpanId", "OccurredAt"]);

      expect(sql).toContain("cityHash64(k.TraceId, k.SpanId) %");
      expect(sql).not.toContain("cityHash64(k.TraceId) %");
    });
  });
});

describe("given a statement projecting the thread id", () => {
  describe("when the sample pass is composed", () => {
    /** @scenario "A key or sample pass reads the other key columns only for the page's row ids" */
    it("picks the sampled trace ids alone, then reads the thread id only for them", () => {
      const { sql } = sampleKeys(["ThreadId", "OccurredAt"]);

      expect(sql).toBe(
        `SELECT q.TraceId AS TraceId, q.ThreadId AS ThreadId, q.OccurredAt AS OccurredAt\n` +
          `FROM (\n${SQL}\n) AS q\nWHERE q.TraceId IN (\n` +
          `SELECT k.TraceId\nFROM (\n${SQL}\n) AS k\n` +
          `WHERE cityHash64(k.TraceId) % {${LWQL_PASS_SAMPLE_BUCKET_PARAMETER}:UInt64} = 0\n` +
          `ORDER BY k.TraceId\nLIMIT 50\n)\nORDER BY q.TraceId\nLIMIT 50`,
      );
    });

    /** @scenario "A key or sample pass reads the other key columns only for the page's row ids" */
    it("restricts by the trace and span pair when the rows are spans", () => {
      const { sql } = sampleKeys(["SpanId", "OccurredAt"]);

      expect(sql).toContain("WHERE (q.TraceId, q.SpanId) IN (\nSELECT k.TraceId, k.SpanId\n");
      expect(sql).toContain("ORDER BY (k.TraceId, k.SpanId)\nLIMIT 50\n)");
    });
  });

  describe("when a later page's key pass is composed", () => {
    /** @scenario "A key or sample pass reads the other key columns only for the page's row ids" */
    it("pages on the trace ids alone, then reads the thread id only for that page", () => {
      const { sql } = keyPass({
        keyColumns: ["ThreadId"],
        after: { traceId: "t0", spanId: null },
      });

      expect(sql).toBe(
        `SELECT q.TraceId AS TraceId, q.ThreadId AS ThreadId\n` +
          `FROM (\n${SQL}\n) AS q\nWHERE q.TraceId IN (\n` +
          `SELECT k.TraceId\nFROM (\n${SQL}\n) AS k\n` +
          `WHERE k.TraceId > {${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}\n` +
          `ORDER BY k.TraceId\nLIMIT 501\n)\nORDER BY q.TraceId\nLIMIT 501`,
      );
    });
  });

  describe("when the pass projects no key column beyond the ids", () => {
    /** @scenario "A key or sample pass reads the other key columns only for the page's row ids" */
    it("reads the statement once", () => {
      const { sql } = keyPass({ keyColumns: ["SpanId"], sql: SPAN_SQL });

      expect(sql.split(SPAN_SQL)).toHaveLength(2);
      expect(sql).not.toContain(" IN (");
    });
  });
});

describe("given a pass that reads its keys in two steps", () => {
  const SAMPLE = { kind: "sample", keyColumns: ["ThreadId"], limit: 50, buckets: 7 } as const;
  const LATER = {
    kind: "keys",
    keyColumns: ["SpanId", "ThreadId"],
    limit: 501,
    after: { traceId: "t0", spanId: "s0" },
  } as const;

  describe("when it projects a key column beyond the ids", () => {
    /** @scenario "A key or sample pass reads its keys over the trace-ids twin, cut by its page's traces" */
    it("reads in two steps; a pass of the ids alone, a probe, a count or a page does not", () => {
      expect(readsKeysByTraceIds(SAMPLE)).toBe(true);
      expect(readsKeysByTraceIds(LATER)).toBe(true);
      expect(readsKeysByTraceIds({ kind: "keys", keyColumns: ["SpanId"], limit: 5 })).toBe(false);
      expect(readsKeysByTraceIds({ kind: "page", traceIds: ["t1"] })).toBe(false);
      expect(readsKeysByTraceIds({ kind: "count", limit: 5 })).toBe(false);
    });
  });

  describe("when the first step is composed", () => {
    /** @scenario "A key or sample pass reads its keys over the trace-ids twin, cut by its page's traces" */
    it("reads the page's row ids alone, with the page's own values", () => {
      expect(langWatchQLPassRowIdsSql({ sql: SQL, pass: SAMPLE })).toEqual({
        sql:
          `SELECT k.TraceId\nFROM (\n${SQL}\n) AS k\n` +
          `WHERE cityHash64(k.TraceId) % {${LWQL_PASS_SAMPLE_BUCKET_PARAMETER}:UInt64} = 0\n` +
          `ORDER BY k.TraceId\nLIMIT 50`,
        parameters: { [LWQL_PASS_SAMPLE_BUCKET_PARAMETER]: 7 },
      });
    });
  });

  describe("when the second step is composed", () => {
    /** @scenario "A key or sample pass reads its keys over the trace-ids twin, cut by its page's traces" */
    it("reads the keys of the page's traces under the same condition, order and limit", () => {
      expect(langWatchQLPassKeysOfTracesSql({ sql: SQL, pass: SAMPLE, traceIds: ["t1"] })).toEqual({
        sql:
          `SELECT q.TraceId AS TraceId, q.ThreadId AS ThreadId\nFROM (\n${SQL}\n) AS q\n` +
          `WHERE cityHash64(q.TraceId) % {${LWQL_PASS_SAMPLE_BUCKET_PARAMETER}:UInt64} = 0 ` +
          `AND q.TraceId IN ({${LWQL_PASS_TRACE_IDS_PARAMETER}:Array(String)})\n` +
          `ORDER BY q.TraceId\nLIMIT 50`,
        parameters: {
          [LWQL_PASS_SAMPLE_BUCKET_PARAMETER]: 7,
          [LWQL_PASS_TRACE_IDS_PARAMETER]: ["t1"],
        },
      });
    });

    /** @scenario "A key or sample pass reads its keys over the trace-ids twin, cut by its page's traces" */
    it("keeps a span page's cursor and order beside the traces", () => {
      const { sql, parameters } = langWatchQLPassKeysOfTracesSql({
        sql: SPAN_SQL,
        pass: LATER,
        traceIds: ["t1", "t2"],
      });

      expect(sql).toContain(
        `WHERE (q.TraceId, q.SpanId) > ({${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}, ` +
          `{${LWQL_PASS_AFTER_SPAN_PARAMETER}:String}) AND q.TraceId IN (`,
      );
      expect(sql).toContain("ORDER BY (q.TraceId, q.SpanId)\nLIMIT 501");
      expect(parameters).toEqual({
        [LWQL_PASS_AFTER_TRACE_PARAMETER]: "t0",
        [LWQL_PASS_AFTER_SPAN_PARAMETER]: "s0",
        [LWQL_PASS_TRACE_IDS_PARAMETER]: ["t1", "t2"],
      });
    });
  });
});

describe("given a page pass over conversations", () => {
  const CONVERSATION_SQL =
    "SELECT TraceId, ConversationId, llm_readable_thread(ConversationId, 8000) AS conversation\n" +
    "FROM conversations\nWHERE TraceCount >= 2 AND HasError = 0";
  const page = (sql: string) =>
    langWatchQLPassSql({
      sql,
      pass: { kind: "page", traceIds: ["t9"], conversationIds: ["c1"] },
    });

  describe("when it is given the conversations its traces end", () => {
    /** @scenario "A page given conversations restricts the statement by their ids too" */
    it("restricts the rows by the trace ids and the conversation ids, both bound", () => {
      const pass = page(CONVERSATION_SQL);

      expect(pass.sql).toContain(CONVERSATION_SQL);
      expect(pass.sql).toContain(
        `WHERE q.TraceId IN ({${LWQL_HYDRATION_TRACE_IDS_PARAMETER}:Array(String)}) ` +
          `AND q.ConversationId IN ({${LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER}:Array(String)})`,
      );
      expect(pass.parameters).toEqual({
        [LWQL_HYDRATION_TRACE_IDS_PARAMETER]: ["t9"],
        [LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER]: ["c1"],
      });
    });

    /** @scenario "A page given conversations restricts the statement by their ids too" */
    it.each([
      "SELECT * FROM conversations WHERE TraceCount >= 2",
      "SELECT TraceId, conversations.ConversationId FROM conversations",
      "SELECT TraceId, ConversationId AS ConversationId FROM conversations",
    ])("accepts a statement that outputs ConversationId: %s", (sql) => {
      expect(() => page(sql)).not.toThrow();
    });
  });

  describe("when the statement does not output ConversationId", () => {
    /** @scenario "A page given conversations refuses a statement without ConversationId" */
    it.each([
      "SELECT TraceId FROM conversations",
      "SELECT TraceId, ConversationId AS thread FROM conversations",
      "SELECT TraceId, UserId AS ConversationIdish FROM conversations",
    ])("refuses %s with lwql_pass_column_missing", (sql) => {
      expect(() => page(sql)).toThrow(
        expect.objectContaining({
          code: "lwql_pass_column_missing",
          meta: { column: "ConversationId" },
        }),
      );
    });

    /** @scenario "A page without conversations reads as before" */
    it("still composes the trace-only page when no conversations are given", () => {
      const pass = langWatchQLPassSql({
        sql: "SELECT TraceId FROM conversations",
        pass: { kind: "page", traceIds: ["t9"] },
      });

      expect(pass.sql).not.toContain("ConversationId");
      expect(pass.parameters).toEqual({ [LWQL_HYDRATION_TRACE_IDS_PARAMETER]: ["t9"] });
    });
  });
});

describe("given a keys pass in spread order", () => {
  const spread = ({
    keyColumns,
    after,
    sql = SQL,
  }: {
    keyColumns: readonly LangWatchQLPassKeyColumn[];
    after?: { traceId: string; spanId: string | null };
    sql?: string;
  }) =>
    langWatchQLPassSql({
      sql,
      pass: { kind: "keys", keyColumns, limit: 501, order: "spread", ...(after ? { after } : {}) },
    });

  describe("when the newest traces are asked for", () => {
    it("orders by the row's time, takes each trace once and leaves out rows with none", () => {
      const { sql, parameters } = langWatchQLPassSql({
        sql: SQL,
        pass: { kind: "newest", limit: 6 },
      });

      expect(sql).toBe(
        `SELECT q.TraceId AS TraceId\nFROM (\n${SQL}\n) AS q\nWHERE q.TraceId != ''` +
          "\nORDER BY q.lwql_row_time DESC, q.TraceId\nLIMIT 1 BY q.TraceId\nLIMIT 6",
      );
      expect(parameters).toEqual({});
    });
  });

  describe("when the first page is composed", () => {
    /** @scenario "A window pages its keys in a stable order spread over the whole window" */
    it("orders by the trace id's hash, then the id, and bounds the page", () => {
      const { sql } = spread({ keyColumns: [] });

      expect(sql).toContain("ORDER BY (cityHash64(q.TraceId), q.TraceId)\nLIMIT 501");
    });
  });

  describe("when a later page is composed", () => {
    /** @scenario "A window pages its keys in a stable order spread over the whole window" */
    it("starts after the cursor's place in the same hashed order", () => {
      const pass = spread({ keyColumns: [], after: { traceId: "t0", spanId: null } });
      const cursor = `{${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`;

      expect(pass.sql).toContain(
        `WHERE (cityHash64(q.TraceId), q.TraceId) > (cityHash64(${cursor}), ${cursor})`,
      );
      expect(pass.parameters).toEqual({ [LWQL_PASS_AFTER_TRACE_PARAMETER]: "t0" });
    });

    /** @scenario "A window pages its keys in a stable order spread over the whole window" */
    it("hashes the trace and span pair on both sides when the rows are spans", () => {
      const pass = spread({
        keyColumns: ["SpanId"],
        after: { traceId: "t0", spanId: "s0" },
        sql: SPAN_SQL,
      });
      const trace = `{${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`;
      const span = `{${LWQL_PASS_AFTER_SPAN_PARAMETER}:String}`;

      expect(pass.sql).toContain(
        "WHERE (cityHash64(q.TraceId, q.SpanId), q.TraceId, q.SpanId) > " +
          `(cityHash64(${trace}, ${span}), ${trace}, ${span})`,
      );
      expect(pass.sql).toContain("ORDER BY (cityHash64(q.TraceId, q.SpanId), q.TraceId, q.SpanId)");
    });

    /** @scenario "A window pages its keys in a stable order spread over the whole window" */
    it("keeps the hashed order in both steps of a two-step read", () => {
      const pass = {
        kind: "keys",
        keyColumns: ["ConversationId"],
        limit: 501,
        order: "spread",
      } as const;

      expect(langWatchQLPassRowIdsSql({ sql: SQL, pass }).sql).toContain(
        "ORDER BY (cityHash64(k.TraceId), k.TraceId)",
      );
      expect(langWatchQLPassKeysOfTracesSql({ sql: SQL, pass, traceIds: ["t1"] }).sql).toContain(
        "ORDER BY (cityHash64(q.TraceId), q.TraceId)",
      );
    });
  });
});

describe("given a keys pass asking for the newest traces", () => {
  const newest = (keyColumns: readonly LangWatchQLPassKeyColumn[]) =>
    ({ kind: "keys", keyColumns, limit: 21, newestSinceMs: 1_000 }) as const;

  describe("when it reads the trace ids alone", () => {
    it("orders by the trace's own time and cuts both reads at the start it names", () => {
      const pass = langWatchQLPassSql({ sql: SQL, pass: newest([]) });

      expect(pass.sql).toContain(SQL);
      expect(pass.sql).toContain(
        "ORDER BY t.OccurredAt DESC, t.TraceId DESC\nLIMIT 1 BY t.TraceId\nLIMIT 21",
      );
      expect(pass.sql.split(`{${LWQL_PASS_NEWEST_SINCE_PARAMETER}:Int64}`)).toHaveLength(3);
      expect(pass.parameters).toEqual({ [LWQL_PASS_NEWEST_SINCE_PARAMETER]: 1_000 });
    });
  });

  describe("when the window ends before now", () => {
    it("cuts both reads at that end too", () => {
      const pass = langWatchQLPassSql({
        sql: SQL,
        pass: { ...newest([]), newestUntilMs: 5_000 },
      });

      expect(pass.sql.split(`{${LWQL_PASS_NEWEST_UNTIL_PARAMETER}:Int64}`)).toHaveLength(3);
      expect(pass.parameters).toEqual({
        [LWQL_PASS_NEWEST_SINCE_PARAMETER]: 1_000,
        [LWQL_PASS_NEWEST_UNTIL_PARAMETER]: 5_000,
      });
    });
  });

  describe("when it reads the conversation too", () => {
    it("is one read, never the two-step one that orders by id", () => {
      expect(readsKeysByTraceIds(newest(["ConversationId"]))).toBe(false);
      expect(langWatchQLPassSql({ sql: SQL, pass: newest(["ConversationId"]) }).sql).toContain(
        "SELECT q.TraceId AS TraceId, q.ConversationId AS ConversationId",
      );
    });
  });
});

describe("given a statement whose columns carry the wrappers' own names", () => {
  const NAMED = "SELECT TraceId, OccurredAt, 1 AS q, 2 AS k, 3 AS n FROM traces";
  const passes: readonly LangWatchQLPass[] = [
    { kind: "probe" },
    { kind: "count", limit: 5 },
    { kind: "keys", keyColumns: [], limit: 5 },
    { kind: "keys", keyColumns: ["OccurredAt"], limit: 5 },
    { kind: "keys", keyColumns: ["OccurredAt"], limit: 5, newestSinceMs: 1_000 },
    { kind: "keys", keyColumns: [], limit: 5, newestSinceMs: 1_000 },
    { kind: "sample", keyColumns: ["OccurredAt"], limit: 5, buckets: 7 },
    { kind: "newest", limit: 5 },
    { kind: "page", traceIds: ["a"] },
  ];

  describe("when any pass is composed", () => {
    /** @scenario "A result column may carry any name, a wrapper's own included" */
    it("reads the statement under a name none of its columns has", () => {
      const composed = [
        ...passes.map((pass) => langWatchQLPassSql({ sql: NAMED, pass })),
        langWatchQLPassKeysOfTracesSql({
          sql: NAMED,
          pass: { kind: "keys", keyColumns: ["OccurredAt"], limit: 5 },
          traceIds: ["a"],
        }),
      ];

      for (const { sql } of composed) {
        const wrapper = sql.replaceAll(NAMED, "");
        expect(wrapper).toMatch(/\bAS [qkn]_2\b/);
        expect(wrapper).not.toMatch(/\b[qkn]\b/);
      }
    });
  });
});
