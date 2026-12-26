/**
 * @vitest-environment node
 * Setting up a query over `/api/v1/monitors` without the editor: its defaults and its check.
 * @see modules/monitor/specs/online-evaluation-query-api.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { MonitorQueryDefaults, MonitorQueryDescription } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { errorCodeOf, mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const QUERY = "SELECT TraceId, CapturedInput AS input FROM traces";

const ACCEPTING = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async () => ({
    valid: true,
    view: "traces",
    conditions: [],
    selections: [
      { text: "TraceId", alias: null, appFunction: null },
      { text: "CapturedInput", alias: "input", appFunction: null },
    ],
    parameters: [],
    hasLimit: false,
  }),
});

const UNPARSEABLE = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async () => ({
    valid: false,
    issues: [
      { code: "PARSE_FAILED", message: "Syntax error near 'FORM'.", at: { line: 1, column: 15 } },
    ],
  }),
});

describe("GET /api/v1/monitors/defaults", () => {
  describe("when the project has the query fields", () => {
    /** @scenario "The REST API answers the default query of a level" */
    it("answers the conversation query, its variables and its end rule", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true });

      const response = await api.get("/api/v1/monitors/defaults?level=conversation");

      expect(response.status).toBe(200);
      const body: MonitorQueryDefaults = await response.json();
      expect(body).toMatchObject({
        level: "conversation",
        isAvailable: true,
        variables: ["conversation"],
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      });
      expect(body.query).toContain("FROM conversations\nWHERE Origin IN ('', 'application')");
    });
  });

  describe("when the project does not have the query fields", () => {
    /** @scenario "The defaults say when the project cannot save a query yet" */
    it("answers the trace query as not available", async () => {
      const api = mountMonitorRest();

      const body: MonitorQueryDefaults = await (await api.get("/api/v1/monitors/defaults")).json();

      expect(body).toMatchObject({ level: "trace", isAvailable: false, endRule: null });
    });
  });

  describe("when an evaluator is named", () => {
    /** @scenario "The defaults answer what an evaluator reads" */
    it("answers its checkType and the names its prompt reads", async () => {
      const api = mountMonitorRest({
        onlineEvaluationsEditor: true,
        evaluatorConfigs: {
          "evaluator-1": {
            evaluatorType: "langevals/llm_boolean",
            settings: { prompt: "Is {{conversation}} about {{topic}}?" },
          },
        },
      });

      const body: MonitorQueryDefaults = await (
        await api.get("/api/v1/monitors/defaults?level=conversation&evaluatorId=evaluator-1")
      ).json();

      expect(body.evaluator).toEqual({
        checkType: "langevals/llm_boolean",
        variables: ["conversation", "topic"],
        needsAll: true,
        missingVariables: ["topic"],
        engine: { kind: "llm_judge", prompt: "Is {{conversation}} about {{topic}}?" },
      });
    });

    /** @scenario "The defaults for an evaluator the project does not have are refused" */
    it("answers 404 for one the project does not have", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true });

      const response = await api.get("/api/v1/monitors/defaults?evaluatorId=evaluator-9");

      expect(response.status).toBe(404);
      await expect(errorCodeOf(response)).resolves.toBe("evaluator_not_found");
    });
  });

  describe("when the level does not exist", () => {
    /** @scenario "The defaults of a level that does not exist are refused" */
    it("answers 422 validation_error", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true });

      const response = await api.get("/api/v1/monitors/defaults?level=session");

      expect(response.status).toBe(422);
      await expect(errorCodeOf(response)).resolves.toBe("validation_error");
    });
  });
});

describe("POST /api/v1/monitors/describe-query", () => {
  describe("when the query is valid", () => {
    /** @scenario "The REST API checks a query without saving it" */
    it("answers its match plan and creates nothing", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: ACCEPTING });

      const response = await api.post("/api/v1/monitors/describe-query", {
        level: "trace",
        query: QUERY,
      });

      expect(response.status).toBe(200);
      const body: MonitorQueryDescription = await response.json();
      expect(body).toMatchObject({
        valid: true,
        matchPlan: { mode: "streaming", variables: [{ name: "input" }] },
      });
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });
  });

  describe("when the query does not parse", () => {
    /** @scenario "The REST check answers every issue of an invalid query" */
    it("answers 200 with the issue and where it is", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: UNPARSEABLE });

      const response = await api.post("/api/v1/monitors/describe-query", {
        level: "trace",
        query: "SELECT TraceId FORM traces",
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        valid: false,
        issues: [
          {
            field: "query",
            code: "PARSE_FAILED",
            message: "Syntax error near 'FORM'.",
            at: { line: 1, column: 15 },
          },
        ],
      });
    });
  });

  describe("when the key cannot view evaluations", () => {
    /** @scenario "Checking a query needs permission to view evaluations" */
    it("refuses the defaults and the check with 403", async () => {
      const api = mountMonitorRest({
        onlineEvaluationsEditor: true,
        analytics: ACCEPTING,
        holds: (permission) => permission !== "evaluations:view",
      });

      const read = await api.get("/api/v1/monitors/defaults");
      const checked = await api.post("/api/v1/monitors/describe-query", {
        level: "trace",
        query: QUERY,
      });

      expect([read.status, checked.status]).toEqual([403, 403]);
    });
  });
});

describe("POST /api/v1/monitors", () => {
  describe("when the create sends no query", () => {
    /** @scenario "A create without a query applies no default" */
    it("stores neither a query nor an end rule", async () => {
      const api = mountMonitorRest({ onlineEvaluationsEditor: true, analytics: ACCEPTING });

      const response = await api.post("/api/v1/monitors", {
        name: "Web answers",
        checkType: "langevals/llm_boolean",
        evaluatorId: "evaluator-1",
        level: "thread",
      });

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        level: "thread",
        query: null,
        endRule: null,
      });
    });
  });
});
