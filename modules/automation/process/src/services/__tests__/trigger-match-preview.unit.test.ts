/**
 * @vitest-environment node
 * The recent traces an unsaved trigger query matched: run once as the member, ids only.
 * @see specs/trigger-match-preview.feature
 */
import {
  type AnalyticsApi,
  LangWatchQLNotPermittedError,
  type LangWatchQLPassInput,
  type LangWatchQLQueryResult,
  type LangWatchQLRunCaller,
  type LangWatchQLViolation,
} from "@langwatch/analytics-contract";
import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  type TriggerMatchPlan,
  type TriggerQueryDescription,
} from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { contentRestriction } from "../../__tests__/fixtures/content-restriction.fixture.ts";
import { microbatchPlan } from "../../__tests__/testing.ts";
import { TriggerMatchPreviewService } from "../trigger-match-preview.service.ts";
import {
  BROKEN_QUERY,
  followUpRig,
  PROJECT,
  rowsQuery,
  valueQuery,
} from "./fixtures/follow-up-actions.fixture.ts";

const NOW = Date.UTC(2026, 11, 24, 12);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const TRACES_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const KEY = {
  credential: {
    kind: "apiKey",
    apiKeyId: "key-1",
    userId: null,
    organizationId: "organization-1",
    projectId: PROJECT,
    teamId: "team-1",
  },
} as const;
const MEMBER: LangWatchQLRunCaller = {
  project: { id: PROJECT, lwqlKey: "key" },
  protections: { catalogue: { permissions: [] }, canSeeCapturedOutput: false },
};

function resultOf(rows: Record<string, unknown>[]): LangWatchQLQueryResult {
  return {
    columns: [],
    rows,
    statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: rows.length },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
  };
}

type Describe = (input: { query: string }) => Promise<TriggerQueryDescription>;

/** A preview over the matched ids, keeping what it asked analytics. */
function rig({
  rows,
  describe: describeQuery,
  run,
  deadlineMs,
  restricted = false,
}: {
  rows?: string[];
  describe?: Describe;
  run?: AnalyticsApi["executeLangWatchQLPass"];
  deadlineMs?: number;
  /** Whether the project's content setting hides captured text. */
  restricted?: boolean;
} = {}) {
  const passes: LangWatchQLPassInput[] = [];
  const calls: string[] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    resolveRunCaller: async ({ userId }) => {
      calls.push(`caller:${userId}`);
      return MEMBER;
    },
    resolveApiKeyRunCaller: async () => MEMBER.project,
    resolveApiKeyProtections: async ({ credential }) => {
      calls.push(`caller:${credential.kind === "apiKey" ? credential.apiKeyId : credential.kind}`);
      return MEMBER.protections;
    },
    assertLangWatchQLWithinBounds: async () => void calls.push("bounds"),
    executeLangWatchQLPass: async (input) => {
      calls.push("pass");
      passes.push(input);
      if (run) return run(input);
      return resultOf((rows ?? []).map((TraceId) => ({ TraceId })));
    },
  });
  const { queries } = followUpRig();
  const service = TriggerMatchPreviewService.create({
    queries: {
      describe: describeQuery ?? queries.describe.bind(queries),
      check: describeQuery ?? queries.check.bind(queries),
    },
    analytics,
    traces: { hideRestrictedContent: contentRestriction({ restricted }) },
    now: () => NOW,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  const preview = (query: string) =>
    service.preview({ projectId: PROJECT, query, userId: "user-1" });
  const check = (query: string, monitorId: string | null = null) =>
    service.check({ projectId: PROJECT, query, monitorId, reader: KEY });
  return { preview, check, passes, calls };
}

/** A description of a rows statement on traces, as the planner answers it. */
function describedAs({
  plan = {},
  selections = [{ text: "TraceId", alias: null }],
}: {
  plan?: Partial<TriggerMatchPlan>;
  selections?: { text: string; alias: string | null }[];
} = {}): Describe {
  return async () => ({
    valid: true,
    plan: { ...microbatchPlan(), ...plan },
    selections,
  });
}

describe("TriggerMatchPreviewService", () => {
  describe("given a query on traces that matches more than the preview lists", () => {
    /** @scenario "A query on traces previews at most 5 matched traces" */
    it("answers five ids, says there are more and runs as the member over a week", async () => {
      const describeQuery = vi.fn(describedAs());
      const { preview, passes, calls } = rig({
        describe: describeQuery,
        rows: ["t1", "t2", "t3", "t4", "t5", "t6"],
      });

      expect(await preview(TRACES_QUERY)).toEqual({
        status: "ready",
        window: { from: NOW - WEEK_MS, to: NOW },
        traceIds: ["t1", "t2", "t3", "t4", "t5"],
        hasMore: true,
        hidesText: false,
      });
      expect(describeQuery).toHaveBeenCalledWith(
        expect.objectContaining({ saver: { userId: "user-1" } }),
      );
      expect(calls).toEqual(["caller:user-1", "bounds", "pass"]);
      expect(passes[0]).toMatchObject({
        ...MEMBER,
        sql: "SELECT TraceId\n, OccurredAt AS lwql_row_time\nFROM traces WHERE TotalCost > 1",
        isInstantEvalsEnabled: false,
        pass: { kind: "newest", limit: 6 },
        window: { fromMs: NOW - WEEK_MS },
      });
    });
  });

  describe("given a query on evaluations", () => {
    /** @scenario "A query on evaluations previews the traces its results are on" */
    it("asks for each trace once, by its newest result, and leaves offline results out", async () => {
      const { preview, passes } = rig({ rows: ["t3", "t1"] });

      expect(await preview(rowsQuery("mon-1"))).toMatchObject({
        traceIds: ["t3", "t1"],
        hasMore: false,
      });
      expect(passes).toHaveLength(1);
      expect(passes[0]?.pass).toEqual({ kind: "newest", limit: 6 });
      expect(passes[0]?.sql).toContain(`WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD} AND (`);
      expect(passes[0]?.sql).toContain("ScheduledAt AS lwql_row_time");
    });

    it("reads every online result when the query has no condition", async () => {
      const { preview, passes } = rig({
        describe: describedAs({ plan: { subject: "evaluations", conditions: [] } }),
        rows: ["t1"],
      });

      expect(await preview("SELECT TraceId FROM evaluations")).toMatchObject({ traceIds: ["t1"] });
      expect(passes[0]?.sql).toBe(
        "SELECT TraceId\n, ScheduledAt AS lwql_row_time\n" +
          `FROM evaluations WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD}`,
      );
    });
  });

  describe("given a project whose content setting hides trace text", () => {
    /** @scenario "The preview hides the text the sent message hides" */
    it("says that every message hides it", async () => {
      const { preview } = rig({ describe: describedAs(), rows: ["t1"], restricted: true });

      expect(await preview(TRACES_QUERY)).toMatchObject({ traceIds: ["t1"], hidesText: true });
    });
  });

  describe("given a query that matches nothing", () => {
    /** @scenario "A query matching nothing previews no traces" */
    it("is ready with no traces", async () => {
      const { preview } = rig({ describe: describedAs(), rows: [] });

      expect(await preview(TRACES_QUERY)).toMatchObject({
        status: "ready",
        traceIds: [],
        hasMore: false,
      });
    });
  });

  describe("given a query with no single matches to list", () => {
    /** @scenario "A query with no single matches says why there is nothing to list" */
    it.each([
      { reason: "value", query: valueQuery("mon-1"), describe: undefined },
      { reason: "invalid", query: BROKEN_QUERY, describe: undefined },
      {
        reason: "trace_id",
        query: "SELECT TraceName FROM traces WHERE TotalCost > 1",
        describe: describedAs({ selections: [{ text: "TraceName", alias: null }] }),
      },
    ])("answers $reason and runs nothing", async ({ reason, query, describe: described }) => {
      const { preview, calls } = rig(described ? { describe: described } : {});

      expect(await preview(query)).toEqual({ status: "unavailable", reason });
      expect(calls).toEqual([]);
    });
  });

  describe("given an API key that checks a query", () => {
    /** @scenario "A key checks a query and reads the traces it matched" */
    it("answers five ids beside the plan, and runs as the key", async () => {
      const describeQuery = vi.fn(describedAs());
      const { check, calls } = rig({
        describe: describeQuery,
        rows: ["t1", "t2", "t3", "t4", "t5", "t6"],
      });

      expect(await check(TRACES_QUERY)).toMatchObject({
        valid: true,
        plan: { subject: "traces" },
        matches: { status: "ready", traceIds: ["t1", "t2", "t3", "t4", "t5"], hasMore: true },
      });
      expect(describeQuery).toHaveBeenCalledWith(expect.objectContaining({ saver: KEY }));
      expect(calls).toEqual(["caller:key-1", "bounds", "pass"]);
    });

    /** @scenario "A query a save would refuse is answered with its issues" */
    it("answers the issues and runs nothing", async () => {
      const { check, calls } = rig();

      expect(await check(rowsQuery("mon-1"), "mon-2")).toMatchObject({
        valid: false,
        issues: [{ code: "monitor_mismatch" }],
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "A query about an evaluation that does not exist is not valid" */
    it("answers that the evaluation does not exist and runs nothing", async () => {
      const { check, calls } = rig();

      expect(await check(rowsQuery("gone"), "gone")).toMatchObject({
        valid: false,
        issues: [{ code: "monitor_not_found" }],
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "Another column named TraceId is not listed" */
    it.each([
      "CapturedOutput AS TraceId",
      "concat(TraceId, CapturedOutput) AS TraceId",
      "argMax(CapturedOutput, TraceId) AS TraceId",
    ])("does not list %s", async (text) => {
      const { check, calls } = rig({
        describe: describedAs({ selections: [{ text, alias: "TraceId" }] }),
        rows: ["t1"],
      });

      expect(await check(TRACES_QUERY)).toMatchObject({
        matches: { status: "unavailable", reason: "trace_id" },
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "Another column named TraceId is not listed" */
    it("does not list captured text named TraceId behind the trace's own id", async () => {
      const selections = [
        { text: "TraceId", alias: null },
        { text: "CapturedOutput AS TraceId", alias: "TraceId" },
      ];
      const { check, calls } = rig({ describe: describedAs({ selections }), rows: ["t1"] });

      expect(await check(TRACES_QUERY)).toMatchObject({
        matches: { status: "unavailable", reason: "trace_id" },
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "A query that gives TraceId another meaning is not listed" */
    it.each([
      "WITH CapturedOutput AS TraceId SELECT TraceId FROM traces",
      "/* x */ WITH traces AS (SELECT CapturedOutput AS TraceId FROM traces) SELECT TraceId FROM traces",
      'SELECT TraceId, length(CapturedOutput AS "TraceId") FROM traces',
      "SELECT TraceId FROM traces WHERE (CapturedOutput AS TraceId) != ''",
    ])("does not list %s", async (query) => {
      const { check, calls } = rig({ describe: describedAs(), rows: ["t1"] });

      expect(await check(query)).toMatchObject({
        matches: { status: "unavailable", reason: "trace_id" },
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "A query that gives TraceId another meaning is not listed" */
    it("does not list an id named without AS beside text named TraceId inside an expression", async () => {
      const selections = [{ text: "any(TraceId) TraceId", alias: "TraceId" }];
      const { check, calls } = rig({ describe: describedAs({ selections }), rows: ["t1"] });
      const query = "SELECT any(TraceId) TraceId, length(CapturedOutput AS TraceId) FROM traces";

      expect(await check(query)).toMatchObject({
        matches: { status: "unavailable", reason: "trace_id" },
      });
      expect(calls).toEqual([]);
    });

    /** @scenario "A TraceId written with its name is listed" */
    it("lists the matches of a query behind a comment", async () => {
      const { check } = rig({ describe: describedAs(), rows: ["t1"] });

      expect(await check(`-- costly\n/* ones */ ${TRACES_QUERY}`)).toMatchObject({
        matches: { status: "ready", traceIds: ["t1"] },
      });
    });

    // As analytics describes a selection: its text keeps the alias the statement writes.
    /** @scenario "A TraceId written with its name is listed" */
    it.each([
      "TraceId AS TraceId",
      "any(TraceId) AS TraceId",
      "MAX(t.TraceId) as TraceId",
      "argMax(TraceId, OccurredAt) TraceId",
      'anyLast(TraceId) AS "TraceId"',
    ])("lists the matches of %s", async (text) => {
      const { check } = rig({
        describe: describedAs({ selections: [{ text, alias: "TraceId" }] }),
        rows: ["t1"],
      });

      expect(await check(TRACES_QUERY)).toMatchObject({
        matches: { status: "ready", traceIds: ["t1"] },
      });
    });

    const refusedFor = (code: LangWatchQLViolation["code"]) =>
      new LangWatchQLNotPermittedError([{ code, clause: "from", message: "No.", hint: "No." }]);

    /** @scenario "A key that may not read what the query reads is told so" */
    it.each(["TABLE_NOT_ALLOWED", "GATED_COLUMN"] as const)(
      "answers valid with no matches when the read is refused with %s",
      async (code) => {
        const { check } = rig({
          describe: describedAs(),
          run: () => Promise.reject(refusedFor(code)),
        });

        expect(await check(TRACES_QUERY)).toMatchObject({
          valid: true,
          matches: { status: "unavailable", reason: "permission" },
        });
      },
    );

    it("hands on a refusal that is not about the key's permissions", async () => {
      const refusal = refusedFor("FUNCTION_NOT_ALLOWED");
      const { check } = rig({ describe: describedAs(), run: () => Promise.reject(refusal) });

      await expect(check(TRACES_QUERY)).rejects.toBe(refusal);
    });

    /** @scenario "A value alert checked over a key lists no traces" */
    it("says a value lists no traces", async () => {
      const { check, calls } = rig();

      expect(await check(valueQuery("mon-1"), "mon-1")).toMatchObject({
        valid: true,
        plan: { shape: "value" },
        matches: { status: "unavailable", reason: "value" },
      });
      expect(calls).toEqual([]);
    });
  });

  describe("given a query that does not answer in time", () => {
    /** @scenario "A preview that takes too long is refused" */
    it("refuses as a query that timed out", async () => {
      const { preview } = rig({
        describe: describedAs(),
        run: () => new Promise(() => undefined),
        deadlineMs: 20,
      });

      await expect(preview(TRACES_QUERY)).rejects.toMatchObject({ code: "query_timeout" });
    });
  });

  describe("given analytics refuses the run", () => {
    it("hands the refusal on", async () => {
      const refusal = new Error("over the limit");
      const { preview } = rig({ describe: describedAs(), run: () => Promise.reject(refusal) });

      await expect(preview(TRACES_QUERY)).rejects.toBe(refusal);
    });
  });
});
