/**
 * @vitest-environment node
 * The recent traces an unsaved trigger query matched: run once as the member, ids only.
 * @see specs/trigger-match-preview.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLPassInput,
  LangWatchQLQueryResult,
  LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  type TriggerMatchPlan,
  type TriggerQueryDescription,
} from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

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

/** A preview over pages of matched ids, keeping what it asked analytics. */
function rig({
  pages,
  describe: describeQuery,
  run,
  deadlineMs,
}: {
  pages?: string[][];
  describe?: Describe;
  run?: AnalyticsApi["executeLangWatchQLPass"];
  deadlineMs?: number;
} = {}) {
  const passes: LangWatchQLPassInput[] = [];
  const calls: string[] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    resolveRunCaller: async ({ userId }) => {
      calls.push(`caller:${userId}`);
      return MEMBER;
    },
    assertLangWatchQLWithinBounds: async () => void calls.push("bounds"),
    executeLangWatchQLPass: async (input) => {
      calls.push("pass");
      passes.push(input);
      if (run) return run(input);
      return resultOf((pages?.[passes.length - 1] ?? []).map((TraceId) => ({ TraceId })));
    },
  });
  const service = TriggerMatchPreviewService.create({
    queries: {
      describe: describeQuery ?? followUpRig().queries.describe.bind(followUpRig().queries),
    },
    analytics,
    now: () => NOW,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  const preview = (query: string) =>
    service.preview({ projectId: PROJECT, query, userId: "user-1" });
  return { preview, passes, calls };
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
      const { preview, passes, calls } = rig({
        describe: describedAs(),
        pages: [["t1", "t2", "t3", "t4", "t5", "t6"]],
      });

      expect(await preview(TRACES_QUERY)).toEqual({
        status: "ready",
        window: { from: NOW - WEEK_MS, to: NOW },
        traceIds: ["t1", "t2", "t3", "t4", "t5"],
        hasMore: true,
      });
      expect(calls).toEqual(["caller:user-1", "bounds", "pass"]);
      expect(passes[0]).toMatchObject({
        ...MEMBER,
        sql: TRACES_QUERY,
        isInstantEvalsEnabled: false,
        pass: { kind: "keys", limit: 6 },
        window: { fromMs: NOW - WEEK_MS },
      });
    });
  });

  describe("given a query on evaluations", () => {
    /** @scenario "A query on evaluations previews the traces its results are on" */
    it("lists each trace once and leaves offline results out", async () => {
      const { preview, passes } = rig({
        pages: [
          ["t1", "t1", "t1", "t1", "t2", "t2"],
          ["t3", "t3"],
        ],
      });

      expect(await preview(rowsQuery("mon-1"))).toMatchObject({
        traceIds: ["t1", "t2", "t3"],
        hasMore: false,
      });
      expect(passes[0]?.sql).toContain(`WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD} AND (`);
      expect(passes[1]?.pass).toMatchObject({ after: { traceId: "t2", spanId: null } });
    });

    it("reads every online result when the query has no condition", async () => {
      const { preview, passes } = rig({
        describe: describedAs({ plan: { subject: "evaluations", conditions: [] } }),
        pages: [["t1"]],
      });

      expect(await preview("SELECT TraceId FROM evaluations")).toMatchObject({ traceIds: ["t1"] });
      expect(passes[0]?.sql).toBe(
        `SELECT TraceId FROM evaluations WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD}`,
      );
    });

    it("stops after three pages when rows keep repeating a trace", async () => {
      const same = Array.from({ length: 6 }, () => "t1");
      const { preview, passes } = rig({ pages: [same, same, same, same] });

      expect(await preview(rowsQuery("mon-1"))).toMatchObject({ traceIds: ["t1"] });
      expect(passes).toHaveLength(3);
    });
  });

  describe("given a query that matches nothing", () => {
    /** @scenario "A query matching nothing previews no traces" */
    it("is ready with no traces", async () => {
      const { preview } = rig({ describe: describedAs(), pages: [[]] });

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
