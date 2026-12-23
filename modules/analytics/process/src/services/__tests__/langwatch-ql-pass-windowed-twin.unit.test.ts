/**
 * @vitest-environment node
 * A count, key or sample pass over traces between two dates reads the view's windowed twin, and
 * reads the statement as written while the twin is not readable yet (a rolling deploy).
 * @see specs/lwql/dedup-window.feature
 */
import { type LangWatchQLPass, LangWatchQLUnavailableError } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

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

/** Runs `pass`, refusing each statement `refuses` answers a relation for, and what it sent. */
async function runPass({
  pass,
  refuses = () => undefined,
  sent = [],
}: {
  pass: LangWatchQLPass;
  refuses?: (sql: string) => string | undefined;
  sent?: string[];
}) {
  const result = await LangWatchQLPassRunService.create().run({
    sql: STATEMENT,
    pass,
    database: "analytics",
    views: LWQL_VIEW_CATALOG,
    query: ({ sql }) => {
      sent.push(sql);
      const relation = refuses(sql);
      return relation === undefined
        ? Promise.resolve({ rows: ROWS })
        : Promise.reject(refusalOf(relation));
    },
  });
  return { sent, rows: result.rows };
}

const windowMissing = (sql: string) =>
  sql.includes("traces__window(") ? "analytics.traces__window" : undefined;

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

  describe("when the server refuses another relation", () => {
    /** @scenario "A pass reads traces as written while the windowed twin is not readable" */
    it("passes the refusal on, sending nothing more", async () => {
      const sent: string[] = [];

      await expect(
        runPass({ pass: IDS, refuses: () => "analytics.other", sent }),
      ).rejects.toMatchObject({ code: "lwql_unavailable" });
      expect(sent).toHaveLength(1);
    });
  });
});
