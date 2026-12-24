/**
 * @vitest-environment node
 * A count, key or sample pass over traces between two dates reads the view's windowed twin, and
 * the statement as written while the twin is not readable yet or runs out of memory.
 * @see specs/lwql/dedup-window.feature
 */
import {
  type LangWatchQLPass,
  LangWatchQLUnavailableError,
  QueryMemoryExceededError,
} from "@langwatch/analytics-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { langWatchQLPassSql } from "../../rules/langwatch-ql-pass-sql.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLPassRunService } from "../langwatch-ql-pass-run.service.ts";

const STATEMENT =
  "SELECT TraceId, Attributes['gen_ai.conversation.id'] AS ThreadId FROM analytics.traces " +
  "WHERE OccurredAt >= {period_start:DateTime} AND OccurredAt < {period_end:DateTime}";
const ROWS = [{ TraceId: "t1", ThreadId: "a" }];
const IDS: LangWatchQLPass = { kind: "keys", keyColumns: [], limit: 50 };
const THREADS: LangWatchQLPass = { kind: "keys", keyColumns: ["ThreadId"], limit: 50 };

/** As the executor translates ClickHouse's refusal of a relation it does not have. */
const refusalOf = (relation: string) =>
  new LangWatchQLUnavailableError({
    reasons: [
      new Error(
        `Code: 46. DB::Exception: Unknown table function \`${relation}\`. (UNKNOWN_FUNCTION)`,
      ),
    ],
  });

/** Runs `pass`, failing each statement `refuses` answers a refusal for, and what it sent. */
async function runPass({
  pass,
  refuses = () => undefined,
  sent = [],
  service = LangWatchQLPassRunService.create(),
  scope = "project-1",
}: {
  pass: LangWatchQLPass;
  refuses?: (sql: string) => Error | undefined;
  sent?: string[];
  service?: LangWatchQLPassRunService;
  scope?: string;
}) {
  const result = await service.run({
    sql: STATEMENT,
    scope,
    pass,
    database: "analytics",
    views: LWQL_VIEW_CATALOG,
    query: ({ sql }) => {
      sent.push(sql);
      const refusal = refuses(sql);
      return refusal === undefined ? Promise.resolve({ rows: ROWS }) : Promise.reject(refusal);
    },
  });
  return { sent, rows: result.rows };
}

const windowMissing = (sql: string) =>
  sql.includes("traces__window(") ? refusalOf("analytics.traces__window") : undefined;
const windowTooLarge = (sql: string) =>
  sql.includes("traces__window(") ? new QueryMemoryExceededError() : undefined;

describe("given a statement over the traces of one period", () => {
  const PASSES: readonly (readonly [string, LangWatchQLPass])[] = [
    ["a count", { kind: "count", limit: 1_000 }],
    ["a key pass of the ids alone", IDS],
    ["a sample of the ids alone", { kind: "sample", keyColumns: [], limit: 50, buckets: 4 }],
  ];

  describe("when a pass answered by one query runs", () => {
    /** @scenario "Count, key and sample passes read the windowed twin" */
    it.each(PASSES)("reads the windowed twin for %s", async (_case, pass) => {
      const { sent } = await runPass({ pass });

      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("FROM analytics.traces__window(lwql_window_from = ");
      expect(sent[0]).not.toContain("FROM analytics.traces ");
    });
  });

  describe("when a key pass picks its page before its keys", () => {
    /** @scenario "Count, key and sample passes read the windowed twin" */
    it("picks the page over the windowed twin, then reads the keys over the trace-ids twin", async () => {
      const { sent } = await runPass({ pass: THREADS });

      expect(sent).toHaveLength(2);
      expect(sent[0]).toContain("traces__window(");
      expect(sent[1]).toContain("traces__ids(");
    });
  });

  describe("when a page pass runs", () => {
    /** @scenario "Count, key and sample passes read the windowed twin" */
    it("reads the trace-ids twin, cut by its own traces", async () => {
      const { sent } = await runPass({ pass: { kind: "page", traceIds: ["t1"] } });

      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("traces__ids(");
      expect(sent[0]).not.toContain("traces__window(");
    });
  });

  describe("when a probe runs", () => {
    /** @scenario "A probe reads the statement as written" */
    it("sends the statement as written, once", async () => {
      const pass: LangWatchQLPass = { kind: "probe" };

      const { sent } = await runPass({ pass });

      expect(sent).toEqual([langWatchQLPassSql({ sql: STATEMENT, pass }).sql]);
    });
  });

  describe("when the windowed twin is not readable yet", () => {
    /** @scenario "A pass reads traces as written while the windowed twin is not readable" */
    it.each(PASSES)("sends %s as written and returns its rows", async (_case, pass) => {
      const { sent, rows } = await runPass({ pass, refuses: windowMissing });

      expect(sent).toHaveLength(2);
      expect(sent[1]).toBe(langWatchQLPassSql({ sql: STATEMENT, pass }).sql);
      expect(rows).toEqual(ROWS);
    });

    /** @scenario "A pass reads traces as written while the windowed twin is not readable" */
    it("still reads the keys of a two-step pass over the trace-ids twin", async () => {
      const { sent, rows } = await runPass({ pass: THREADS, refuses: windowMissing });

      expect(sent).toHaveLength(3);
      expect(sent[1]).not.toContain("traces__window(");
      expect(sent[2]).toContain("traces__ids(");
      expect(rows).toEqual(ROWS);
    });
  });

  describe("when the windowed twin runs out of memory", () => {
    /** @scenario "A period with too many traces for the memory limit is read as written" */
    it.each(PASSES)("sends %s as written and returns its rows", async (_case, pass) => {
      const { sent, rows } = await runPass({ pass, refuses: windowTooLarge });

      expect(sent).toHaveLength(2);
      expect(sent[1]).toBe(langWatchQLPassSql({ sql: STATEMENT, pass }).sql);
      expect(rows).toEqual(ROWS);
    });

    describe("and its next page is asked for", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "A period refused for memory is read as written for ten minutes" */
      it("reads that page as written at once, and tries the twin again after ten minutes", async () => {
        vi.useFakeTimers({ now: Date.parse("2026-12-24T00:00:00Z") });
        const service = LangWatchQLPassRunService.create();
        await runPass({ service, pass: IDS, refuses: windowTooLarge });

        const next = await runPass({ service, pass: IDS });
        const other = await runPass({ service, pass: IDS, scope: "project-2" });
        vi.setSystemTime(Date.parse("2026-12-24T00:10:01Z"));
        const later = await runPass({ service, pass: IDS });

        expect(next.sent).toEqual([langWatchQLPassSql({ sql: STATEMENT, pass: IDS }).sql]);
        expect(other.sent[0]).toContain("traces__window(");
        expect(later.sent[0]).toContain("traces__window(");
      });
    });

    /** @scenario "A period with too many traces for the memory limit is read as written" */
    it("refuses the pass when the statement as written runs out of memory too", async () => {
      const sent: string[] = [];

      await expect(
        runPass({ pass: IDS, refuses: () => new QueryMemoryExceededError(), sent }),
      ).rejects.toMatchObject({ code: "query_memory_exceeded" });
      expect(sent).toHaveLength(2);
    });
  });

  describe("when the trace-ids twin runs out of memory", () => {
    /** @scenario "A period with too many traces for the memory limit is read as written" */
    it("refuses the page, sending nothing more", async () => {
      const sent: string[] = [];
      const pass: LangWatchQLPass = { kind: "page", traceIds: ["t1"] };

      await expect(
        runPass({ pass, refuses: () => new QueryMemoryExceededError(), sent }),
      ).rejects.toMatchObject({ code: "query_memory_exceeded" });
      expect(sent).toHaveLength(1);
    });
  });

  describe("when the server refuses another relation", () => {
    /** @scenario "A pass reads traces as written while the windowed twin is not readable" */
    it("passes the refusal on, sending nothing more", async () => {
      const sent: string[] = [];

      await expect(
        runPass({ pass: IDS, refuses: () => refusalOf("analytics.other"), sent }),
      ).rejects.toMatchObject({ code: "lwql_unavailable" });
      expect(sent).toHaveLength(1);
    });
  });
});
