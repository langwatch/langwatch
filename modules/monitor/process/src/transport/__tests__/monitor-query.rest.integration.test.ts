/**
 * @vitest-environment node
 * The online evaluation query over `/api/monitors`: what a refusal carries and what a reader
 * without release_online_evaluations_editor sees.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");
const QUERY = "SELECT TraceId FROM traces WHERE Attributes['metadata.channel'] = 'web'";

const seeded: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: TEST_PROJECT.id,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Web answers",
  slug: "web-answers-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "thread",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
  query: QUERY,
  endRule: null,
  schedule: null,
  dailyCapUsd: 3,
  matchPlan: null,
};

const create = {
  name: "Web answers",
  checkType: "langevals/llm_boolean",
  parameters: {},
  mappings: {},
  evaluatorId: "evaluator-1",
};

/** Analytics refusing every statement as unparseable, as its validator words it. */
const UNPARSEABLE = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async () => ({
    valid: false,
    issues: [
      { code: "PARSE_FAILED", message: "Syntax error near 'FORM'.", at: { line: 1, column: 15 } },
    ],
  }),
});

/** Analytics accepting every statement as a plain read of traces with no conditions. */
const ACCEPTING = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async () => ({
    valid: true,
    view: "traces",
    conditions: [],
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  }),
});

describe("the online evaluation query over REST", () => {
  describe("when a create sends a query that does not parse", () => {
    /** @scenario "A statement that does not parse is refused with every issue" */
    it("answers 422 validation_error listing the query issue", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: UNPARSEABLE });

      const response = await api.post("/api/monitors", {
        ...create,
        query: "SELECT TraceId FORM traces",
      });

      expect(response.status).toBe(422);
      const body: { code?: string; meta?: { issues?: { field: string; code: string }[] } } =
        await response.json();
      expect(body.code).toBe("validation_error");
      expect(body.meta?.issues).toEqual([
        expect.objectContaining({ field: "query", code: "PARSE_FAILED" }),
      ]);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });
  });

  describe("when a create sends a daily cap of zero", () => {
    /** @scenario "A daily cap of zero is refused" */
    it("answers 422 validation_error before the application is touched", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: UNPARSEABLE });

      const response = await api.post("/api/monitors", { ...create, dailyCapUsd: 0 });

      expect(response.status).toBe(422);
      const body: { code?: string } = await response.json();
      expect(body.code).toBe("validation_error");
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });
  });

  describe("when a batch create sends a schedule with every field out of range", () => {
    /** @scenario "A schedule must be a five-field cron with every field in range" */
    it("answers 422 validation_error on the schedule, with a query analytics accepts", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: ACCEPTING });

      const response = await api.post("/api/monitors", {
        ...create,
        level: "batch",
        query: QUERY,
        schedule: { cron: "99 99 99 99 99", timezone: "Europe/Amsterdam", windowDays: 7 },
      });

      expect(response.status).toBe(422);
      const body: { code?: string; meta?: { fields?: string[] } } = await response.json();
      expect(body.code).toBe("validation_error");
      expect(body.meta?.fields).toEqual(["schedule.cron"]);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });
  });

  describe("when the project does not have release_online_evaluations_editor", () => {
    /** @scenario "Without the flag the REST API answers monitors as before" */
    /** @scenario "Without the flag the REST read still answers cappedUntil" */
    it("answers each monitor without the query fields and with its stored level", async () => {
      const api = mountMonitorRest({
        seed: [{ ...seeded, cappedUntil: new Date("2026-12-14T00:00:00.000Z") }],
      });

      const listed: Record<string, unknown>[] = await (await api.get("/api/monitors")).json();
      const single: Record<string, unknown> = await (
        await api.get("/api/monitors/monitor-1")
      ).json();

      for (const monitor of [listed[0], single]) {
        expect(monitor).toMatchObject({
          id: "monitor-1",
          level: "thread",
          cappedUntil: "2026-12-14T00:00:00.000Z",
        });
        for (const field of ["query", "endRule", "schedule", "dailyCapUsd", "matchPlan"]) {
          expect(monitor).not.toHaveProperty(field);
        }
      }
    });

    it("answers them with the query fields once the project has it", async () => {
      const api = mountMonitorRest({ seed: [seeded], onlineEvaluationsEditor: true });

      const listed: Record<string, unknown>[] = await (await api.get("/api/monitors")).json();

      expect(listed[0]).toMatchObject({ level: "thread", query: QUERY, dailyCapUsd: 3 });
    });

    /** @scenario "The link of a monitor with a query opens its own page" */
    it("links to the page of a monitor with a query, and to the drawer without the fields", async () => {
      const linkOf = async (onlineEvaluationsEditor: boolean) => {
        const api = mountMonitorRest({ seed: [seeded], onlineEvaluationsEditor });
        const monitor = (await (await api.get("/api/monitors/monitor-1")).json()) as {
          platformUrl: string;
        };
        return monitor.platformUrl;
      };

      expect(await linkOf(true)).toMatch(/\/online-evaluations\/monitor-1$/);
      expect(await linkOf(false)).toContain("drawer.open=onlineEvaluation");
    });

    /** @scenario "The REST read answers when a capped monitor runs again, as the tRPC read does" */
    it("answers cappedUntil as an ISO instant, and null on a monitor never capped", async () => {
      const capped = {
        ...seeded,
        id: "monitor-capped",
        slug: "web-answers-capped",
        cappedUntil: new Date("2026-12-14T00:00:00.000Z"),
      };
      const api = mountMonitorRest({ seed: [seeded, capped], onlineEvaluationsEditor: true });

      const single: Record<string, unknown> = await (
        await api.get("/api/monitors/monitor-capped")
      ).json();
      const never: Record<string, unknown> = await (
        await api.get("/api/monitors/monitor-1")
      ).json();

      expect(single.cappedUntil).toBe("2026-12-14T00:00:00.000Z");
      expect(never.cappedUntil).toBeNull();
    });
  });
});
