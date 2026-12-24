/**
 * What a LangWatchQL run tells operations: its log line names the caller, the widget and a hash
 * of the statement, never its text, and its metrics count it by caller and outcome only.
 * @see modules/dashboard/specs/dashboards-telemetry.feature
 */
import type { LangWatchQLRunTelemetry } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type * as Observability from "@langwatch/observability";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import { resolveRequestBound } from "@langwatch/plans";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({
  lines: [] as { level: "info" | "warn" | "error"; fields: unknown; message: string }[],
}));

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return {
    ...actual,
    createLogger: () => ({
      info: (fields: unknown, message: string) =>
        logged.lines.push({ level: "info", fields, message }),
      warn: (fields: unknown, message: string) =>
        logged.lines.push({ level: "warn", fields, message }),
      error: (fields: unknown, message: string) =>
        logged.lines.push({ level: "error", fields, message }),
      debug: () => void 0,
    }),
  };
});

import { createHmac } from "node:crypto";

import {
  ClickHouseUnavailableError,
  LWQL_TELEMETRY_CALLERS,
  QueryMemoryExceededError,
  QueryTimeoutError,
} from "@langwatch/analytics-contract";
import { ConfigParseError } from "@langwatch/config";

import {
  analyticsTestSecrets,
  TEST_SESSION_SECRET,
} from "../../app/__tests__/analytics-secrets.fixture.ts";
import { ADMIT_EVERY_PLACEMENT } from "../../app/__tests__/analytics.fixture.ts";
import { AnalyticsModule } from "../../app/analytics.app.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionResult,
  LWQL_TARGETS,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import {
  langWatchQLQueryHash,
  langWatchQLQueryHashKey,
  LWQL_CUSTOM_WIDGET_TEMPLATE,
  LWQL_STOCK_WIDGET_IDS,
  LWQL_UNNAMED_CALLER,
} from "../../rules/langwatch-ql-run-telemetry.rules.ts";
import { LangWatchQLAccessRefusalService } from "../langwatch-ql-access-refusal.service.ts";
import { LangWatchQLRunTelemetryService } from "../langwatch-ql-run-telemetry.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

/** A literal a customer might write, which must never reach the logs. */
const LITERAL = "acme-checkout-flow";
const SQL = `SELECT count() AS n FROM analytics.spans WHERE SpanName = '${LITERAL}' LIMIT 1`;
/** The key the app derives from the deployment secret the fixture sets. */
const QUERY_HASH_KEY = langWatchQLQueryHashKey(TEST_SESSION_SECRET);
const hashOf = (sql: string) => langWatchQLQueryHash({ sql, key: QUERY_HASH_KEY });
const WIDGET_RUN: LangWatchQLRunTelemetry = {
  caller: "dashboard_widget",
  dashboardId: "dashboard-1",
  widgetId: "widget-1",
  templateId: "llm-cost",
};

/** Answers every statement with the rows it was built with. */
class AnsweringExecutor extends LangWatchQLExecutorRepository {
  constructor(private readonly rows: Record<string, unknown>[]) {
    super();
  }

  execute(): Promise<LangWatchQLExecutionResult> {
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: this.rows,
      statistics: { elapsedMs: 250, rowsRead: 4_000, bytesRead: 0, rowsReturned: this.rows.length },
    });
  }
}

async function run({
  rows = [{ n: 3 }],
  sql = SQL,
  telemetry,
}: {
  rows?: Record<string, unknown>[];
  sql?: string;
  telemetry?: LangWatchQLRunTelemetry;
}) {
  const service = LangWatchQLService.create({
    accessRefusals: LangWatchQLAccessRefusalService.create(),
    placement: ADMIT_EVERY_PLACEMENT,
    executor: new AnsweringExecutor(rows),
    database: "analytics",
    runTelemetry: LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY }),
  });
  return service.execute({
    project: { id: "project-1", lwqlKey: "key-1" },
    protections: {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCosts: true,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
    },
    sql,
    ...(telemetry ? { telemetry } : {}),
  });
}

/** The app as boot builds it over memory twins, its secrets from `environment`. */
function analyticsApp(
  environment: Readonly<Record<string, string>> = { NEXTAUTH_SECRET: TEST_SESSION_SECRET },
): Promise<AnalyticsModule> {
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>(),
      authz: createApiFixture<AuthzApi>(),
      dataPrivacy: createApiFixture<DataPrivacyApi>(),
      projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => "org-1" }),
      plans: createApiFixture<EntitlementApi>({
        requestBound: ({ key }) => Promise.resolve(resolveRequestBound(key, "ENTERPRISE")),
      }),
      traces: createApiFixture<TraceApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: MemoryAnalyticsRepositories.create(),
    config: {
      langwatchQl: {
        url: void 0,
        username: void 0,
        database: void 0,
        tenantSetting: void 0,
        postgresHost: void 0,
        accessModelMode: void 0,
        sqlSingleNode: void 0,
        clickhouseCluster: void 0,
        installMethod: void 0,
        aggregateMaxMembers: void 0,
      },
      tenantAnalyticsConcurrency: 4,
      publicBaseUrl: "https://app.langwatch.test",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: analyticsTestSecrets(environment),
  });
}

/**
 * One statement through the key door, as `POST /api/v1/query` calls it, carrying a value the run
 * scope refuses before any project resolves. Resolves the code it was refused with.
 */
async function refusedAtTheKeyDoor({ sql }: { sql: string }): Promise<string> {
  const app = await analyticsApp();
  return app
    .runLangWatchQLForKey({
      reach: { kind: "project", projectId: "project-1" },
      sql,
      // A stray value, as a client could send it: the run scope refuses it with a 422.
      projects: "al" as never,
    })
    .then(
      () => "answered",
      (error: unknown) => (error as { code: string }).code,
    );
}

/**
 * One run through the app's member door, as the workbench and widget routes call it, with no
 * LangWatchQL identity provisioned. Resolves the code it was refused with.
 */
async function refusedAtTheDoor({
  sql,
  telemetry,
  projects,
}: {
  sql: string;
  telemetry: LangWatchQLRunTelemetry;
  projects?: string;
}): Promise<string> {
  const app = await analyticsApp();
  const run = app.executeLangWatchQL({
    project: { id: "project-1", lwqlKey: "key-1" },
    protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
    sql,
    telemetry,
    // A stray value, as a browser could send it: the run scope refuses it with a 422.
    ...(projects === undefined ? {} : { projects: projects as never, userId: "member-1" }),
  });
  return run.then(
    () => "answered",
    (error: unknown) => (error as { code: string }).code,
  );
}

function lineNamed(message: string): Record<string, unknown> {
  const line = logged.lines.find((entry) => entry.message === message);
  expect(line).toBeDefined();
  return line!.fields as Record<string, unknown>;
}

function levelOf(message: string): string | undefined {
  return logged.lines.find((entry) => entry.message === message)?.level;
}

describe("LangWatchQL run telemetry", () => {
  let metrics: RecordingMeterProvider;

  beforeEach(() => {
    logged.lines.length = 0;
    metrics = createRecordingMeterProvider();
    metrics.install();
  });

  afterEach(() => {
    metrics.uninstall();
  });

  describe("given a widget's run that answers rows", () => {
    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("logs the caller, the widget's ids, the hash and ok, and never the statement", async () => {
      await run({ telemetry: WIDGET_RUN });

      const line = lineNamed("LangWatchQL executed");
      expect(line).toMatchObject({
        caller: "dashboard_widget",
        dashboardId: "dashboard-1",
        widgetId: "widget-1",
        templateId: "llm-cost",
        queryHash: hashOf(SQL),
        outcome: "ok",
      });
      expect(JSON.stringify(line)).not.toContain(LITERAL);
    });

    /** @scenario "Telemetry: query metrics carry only low-cardinality labels" */
    it("counts it by caller and outcome, and records its time and rows read by caller", async () => {
      await run({ telemetry: WIDGET_RUN });

      expect(
        metrics.valueOf("lwql_queries_total", { caller: "dashboard_widget", outcome: "ok" }),
      ).toBe(1);
      expect(
        metrics.valuesOf("lwql_query_duration_seconds", { caller: "dashboard_widget" }),
      ).toHaveLength(1);
      expect(metrics.valuesOf("lwql_rows_read", { caller: "dashboard_widget" })).toEqual([4_000]);
    });

    /** @scenario "Telemetry: query metrics carry only low-cardinality labels" */
    it("labels no metric with a project, dashboard or widget id", async () => {
      await run({ telemetry: WIDGET_RUN });

      const labels = new Set(metrics.recorded.flatMap(({ attributes }) => Object.keys(attributes)));
      // `template` is the widget-failure counter's 0 series: a stock widget's id or `custom`.
      expect([...labels].toSorted()).toEqual(["caller", "outcome", "target", "template"]);
    });
  });

  describe("given runs on the shared ClickHouse and on an organisation's own", () => {
    const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

    /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
    it("labels lwql_queries_total target with where it ran, and the histograms not at all", async () => {
      await run({ telemetry: WIDGET_RUN });
      telemetry.recordFailed({
        telemetry: WIDGET_RUN,
        sql: SQL,
        error: new QueryMemoryExceededError(),
        target: "private",
      });

      // A 0 write is a series' start, not a run.
      const runs = metrics.recorded.filter(
        ({ instrument, value }) => instrument === "lwql_queries_total" && value !== 0,
      );
      expect(runs.map(({ attributes }) => attributes)).toEqual([
        { caller: "dashboard_widget", outcome: "ok", target: "shared" },
        { caller: "dashboard_widget", outcome: "query_memory_exceeded", target: "private" },
      ]);
      const others = metrics.recorded.filter(
        ({ instrument }) => instrument !== "lwql_queries_total",
      );
      expect(others.every(({ attributes }) => !("target" in attributes))).toBe(true);
    });

    /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
    it("counts a run refused before its route was chosen as shared", async () => {
      const code = await refusedAtTheDoor({ sql: SQL, telemetry: WIDGET_RUN, projects: "al" });

      expect(
        metrics.valueOf("lwql_queries_total", {
          caller: "dashboard_widget",
          outcome: code,
          target: "shared",
        }),
      ).toBe(1);
    });
  });

  describe("given a run that answers no rows", () => {
    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("logs and counts it as empty", async () => {
      await run({ rows: [], telemetry: { caller: "rest_api" } });

      expect(lineNamed("LangWatchQL executed")).toMatchObject({
        caller: "rest_api",
        outcome: "empty",
      });
      expect(metrics.valueOf("lwql_queries_total", { caller: "rest_api", outcome: "empty" })).toBe(
        1,
      );
    });
  });

  describe("given a run the policy refuses at the member door", () => {
    /** @scenario "Telemetry: a failed query is logged and counted with its error code" */
    it("logs the caller, the hash and the error code, and counts it under that code", async () => {
      const refused = "SELECT * FROM system.tables";

      const code = await refusedAtTheDoor({ sql: refused, telemetry: { caller: "workbench" } });

      expect(code).toMatch(/^lwql_/);
      expect(lineNamed("LangWatchQL failed")).toMatchObject({
        caller: "workbench",
        queryHash: hashOf(refused),
        outcome: code,
      });
      expect(metrics.valueOf("lwql_queries_total", { caller: "workbench", outcome: code })).toBe(1);
    });

    /** @scenario "Telemetry: a failed query is logged at its fault's level with the projects it ran over" */
    it("logs a widget's refused run as a warning naming the project it ran from", async () => {
      // The run scope's 422 for a stray projects value: the caller's fault.
      await refusedAtTheDoor({ sql: SQL, telemetry: WIDGET_RUN, projects: "al" });

      expect(levelOf("LangWatchQL failed")).toBe("warn");
      expect(lineNamed("LangWatchQL failed")).toMatchObject({
        projectId: "project-1",
        projectIds: ["project-1"],
      });
    });
  });

  describe("given a widget's run whose projects the run scope refuses", () => {
    /** @scenario "Telemetry: a failed query is logged and counted with its error code" */
    it("counts the refusal under the widget's caller, before any statement runs", async () => {
      const code = await refusedAtTheDoor({ sql: SQL, telemetry: WIDGET_RUN, projects: "al" });

      expect(lineNamed("LangWatchQL failed")).toMatchObject({
        caller: "dashboard_widget",
        widgetId: "widget-1",
        projectIds: ["project-1"],
        outcome: code,
      });
      expect(
        metrics.valueOf("lwql_queries_total", { caller: "dashboard_widget", outcome: code }),
      ).toBe(1);
      expect(logged.lines.some(({ message }) => message === "LangWatchQL executed")).toBe(false);
    });
  });

  describe("given the app's one telemetry instance", () => {
    /** @scenario "Telemetry: query metrics carry only low-cardinality labels" */
    it("counts an answered run on the instance the service is given, not one of its own", async () => {
      const answered: unknown[] = [];
      const runTelemetry: Pick<LangWatchQLRunTelemetryService, "recordAnswered" | "fieldsFor"> = {
        recordAnswered: (input) => {
          answered.push(input);
          return "ok";
        },
        fieldsFor: () => ({ caller: "dashboard_widget" }),
      };
      const service = LangWatchQLService.create({
        accessRefusals: LangWatchQLAccessRefusalService.create(),
        placement: ADMIT_EVERY_PLACEMENT,
        executor: new AnsweringExecutor([{ n: 1 }]),
        database: "analytics",
        runTelemetry,
      });

      await service.execute({
        project: { id: "project-1", lwqlKey: "key-1" },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: SQL,
        telemetry: WIDGET_RUN,
      });

      expect(answered).toHaveLength(1);
      expect(metrics.recorded).toEqual([]);
    });
  });

  describe("given a run refused at the key door", () => {
    /** @scenario "Telemetry: a failed query is logged and counted with its error code" */
    /** @scenario "Telemetry: the caller is set by the server from the door the query came in by" */
    it("logs it and counts it under rest_api with the refusal's code", async () => {
      const code = await refusedAtTheKeyDoor({ sql: SQL });

      expect(code).not.toBe("answered");
      const line = lineNamed("LangWatchQL failed");
      expect(line).toMatchObject({
        caller: "rest_api",
        projectIds: ["project-1"],
        queryHash: hashOf(SQL),
        outcome: code,
      });
      expect(JSON.stringify(line)).not.toContain(LITERAL);
      expect(metrics.valueOf("lwql_queries_total", { caller: "rest_api", outcome: code })).toBe(1);
    });
  });

  describe("given a run that is cancelled, or fails with an error no module handled", () => {
    const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

    /** @scenario "Telemetry: a failed query is logged and counted with its error code" */
    it("counts a cancelled run as aborted, not as an error", () => {
      telemetry.recordFailed({
        telemetry: WIDGET_RUN,
        sql: SQL,
        error: new DOMException("The run was cancelled", "AbortError"),
        target: "shared",
      });

      expect(lineNamed("LangWatchQL failed")).toMatchObject({ outcome: "aborted" });
      expect(levelOf("LangWatchQL failed")).toBe("info");
      expect(
        metrics.valueOf("lwql_queries_total", { caller: "dashboard_widget", outcome: "aborted" }),
      ).toBe(1);
    });

    /** @scenario "Telemetry: a failed query is logged and counted with its error code" */
    it("counts an error with no handled code as unhandled", () => {
      telemetry.recordFailed({
        telemetry: { caller: "workbench" },
        sql: SQL,
        error: new TypeError("Cannot read properties of undefined"),
        target: "shared",
      });

      expect(lineNamed("LangWatchQL failed")).toMatchObject({ outcome: "unhandled" });
      expect(levelOf("LangWatchQL failed")).toBe("error");
      expect(
        metrics.valueOf("lwql_queries_total", { caller: "workbench", outcome: "unhandled" }),
      ).toBe(1);
    });
  });

  describe("given a run that fails on the platform's side, or on the customer's", () => {
    const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

    /** @scenario "Telemetry: a failed query is logged at its fault's level with the projects it ran over" */
    it("logs a timeout or an unavailable database as an error, with its projects", () => {
      for (const error of [new QueryTimeoutError(30_000), new ClickHouseUnavailableError()]) {
        logged.lines.length = 0;
        telemetry.recordFailed({
          telemetry: WIDGET_RUN,
          sql: SQL,
          error,
          projectIds: ["project-1", "project-2"],
          target: "shared",
        });

        expect(levelOf("LangWatchQL failed"), error.code).toBe("error");
        expect(lineNamed("LangWatchQL failed")).toMatchObject({
          projectId: "project-1",
          projectIds: ["project-1", "project-2"],
          outcome: error.code,
        });
      }
    });

    /** @scenario "Telemetry: a failed query is logged at its fault's level with the projects it ran over" */
    it("logs a query over its memory limit as a warning, and never the error's message", () => {
      const error = new QueryMemoryExceededError();
      telemetry.recordFailed({
        telemetry: WIDGET_RUN,
        sql: SQL,
        error,
        projectIds: ["project-1"],
        target: "shared",
      });

      expect(levelOf("LangWatchQL failed")).toBe("warn");
      const line = lineNamed("LangWatchQL failed");
      expect(line).toMatchObject({ outcome: "query_memory_exceeded" });
      expect(JSON.stringify(line)).not.toContain(error.message);
      expect(JSON.stringify(line)).not.toContain(LITERAL);
    });
  });

  describe("given a dashboard widget's run that fails", () => {
    const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });
    // Each test's provider replays the counter's 0 series; a 0 write counts no failure.
    const widgetFailures = () =>
      metrics.recorded
        .filter(({ instrument }) => instrument === "lwql_dashboard_widget_failures_total")
        .filter(({ value }) => value !== 0)
        .map(({ attributes, value }) => ({ attributes, value }));
    const failWidget = ({ templateId }: { templateId?: string }) =>
      telemetry.recordFailed({
        telemetry: {
          caller: "dashboard_widget",
          dashboardId: "dashboard-1",
          widgetId: "widget-1",
          ...(templateId === undefined ? {} : { templateId }),
        },
        sql: SQL,
        error: new QueryMemoryExceededError(),
        target: "shared",
      });

    /** @scenario "Telemetry: a dashboard widget's failed runs are counted by stock widget and outcome" */
    it("counts a stock widget's failure under its id and the error code, and nothing else", () => {
      failWidget({ templateId: "spend" });

      expect(widgetFailures()).toEqual([
        { attributes: { template: "spend", outcome: "query_memory_exceeded" }, value: 1 },
      ]);
    });

    /** @scenario "Telemetry: a dashboard widget's failed runs are counted by stock widget and outcome" */
    it("keeps the card's own ids on the failure line, not on the metric", () => {
      failWidget({ templateId: "spend" });

      expect(lineNamed("LangWatchQL failed")).toMatchObject({
        dashboardId: "dashboard-1",
        widgetId: "widget-1",
        templateId: "spend",
        outcome: "query_memory_exceeded",
      });
    });

    /** @scenario "Telemetry: a widget not built from a stock widget counts its failures as custom" */
    it("counts a widget with no stock widget behind it as custom", () => {
      failWidget({});

      expect(widgetFailures()).toEqual([
        { attributes: { template: "custom", outcome: "query_memory_exceeded" }, value: 1 },
      ]);
    });

    /** @scenario "Telemetry: a widget not built from a stock widget counts its failures as custom" */
    it("counts a templateId the catalogue does not know as custom, never as its own label", () => {
      for (const templateId of ["llm-cost", "__proto__", "x".repeat(200), "spend' OR 1=1"]) {
        failWidget({ templateId });
      }

      // The fake records one entry per write, so four failures are four entries.
      expect(widgetFailures().map(({ attributes }) => attributes.template)).toEqual([
        "custom",
        "custom",
        "custom",
        "custom",
      ]);
    });

    /** @scenario "Telemetry: a cancelled widget run, or another caller's failure, is no widget failure" */
    it("does not count a widget run the reader cancelled", () => {
      telemetry.recordFailed({
        telemetry: { ...WIDGET_RUN, templateId: "spend" },
        sql: SQL,
        error: new DOMException("The run was cancelled", "AbortError"),
        target: "shared",
      });

      expect(widgetFailures()).toEqual([]);
    });

    /** @scenario "Telemetry: a cancelled widget run, or another caller's failure, is no widget failure" */
    it("does not count another caller's failure, which lwql_queries_total still counts", () => {
      for (const caller of ["workbench", "rest_api", "langy"] as const) {
        telemetry.recordFailed({
          telemetry: { caller, templateId: "spend" },
          sql: SQL,
          error: new QueryMemoryExceededError(),
          target: "shared",
        });
      }
      telemetry.recordFailed({
        telemetry: undefined,
        sql: SQL,
        error: new QueryTimeoutError(1),
        target: "shared",
      });

      expect(widgetFailures()).toEqual([]);
      expect(metrics.valueOf("lwql_queries_total", { outcome: "query_memory_exceeded" })).toBe(3);
    });
  });

  describe("given a process that has run no query yet", () => {
    const memoryHits = (caller?: string) =>
      metrics.recorded.filter(
        ({ instrument, attributes }) =>
          instrument === "lwql_queries_total" &&
          attributes.outcome === "query_memory_exceeded" &&
          (caller === undefined || attributes.caller === caller),
      );

    /** @scenario "Telemetry: each caller's memory-limit count starts at zero" */
    it("writes each caller's query_memory_exceeded series at 0 on each target when the service starts", () => {
      LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

      // The provider is made afresh before each test, so these are this service's writes only.
      const written = memoryHits();
      expect(written.map(({ attributes }) => attributes)).toEqual(
        [...LWQL_TELEMETRY_CALLERS, LWQL_UNNAMED_CALLER].flatMap((caller) => [
          { caller, outcome: "query_memory_exceeded", target: "shared" },
          { caller, outcome: "query_memory_exceeded", target: "private" },
        ]),
      );
      expect(written.map(({ value }) => value)).toEqual(written.map(() => 0));
    });

    /** @scenario "Telemetry: each caller's memory-limit count starts at zero" */
    it("raises the very series it started at 0, on each target, on the first run over the limit", () => {
      const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

      const error = new QueryMemoryExceededError();
      for (const target of LWQL_TARGETS) {
        telemetry.recordFailed({ telemetry: WIDGET_RUN, sql: SQL, error, target });
      }

      // Whole label sets: a 0 series missing a label is another series, and the hit shows no rise.
      const labelsAt = (written: number) =>
        memoryHits("dashboard_widget")
          .filter(({ value }) => value === written)
          .map(({ attributes }) => attributes);
      expect(labelsAt(1)).toHaveLength(LWQL_TARGETS.length);
      expect(labelsAt(1)).toEqual(labelsAt(0));
    });

    /** @scenario "Telemetry: each stock widget's memory-limit failure series starts at 0" */
    it("writes each stock widget's and custom's memory-limit series at 0, and no other", () => {
      LangWatchQLRunTelemetryService.create({ queryHashKey: QUERY_HASH_KEY });

      const written = metrics.recorded
        .filter(({ instrument }) => instrument === "lwql_dashboard_widget_failures_total")
        .map(({ attributes, value }) => ({ attributes, value }));
      expect(written).toEqual(
        [...LWQL_STOCK_WIDGET_IDS, LWQL_CUSTOM_WIDGET_TEMPLATE].map((template) => ({
          attributes: { template, outcome: "query_memory_exceeded" },
          value: 0,
        })),
      );
      expect(written).toContainEqual({
        attributes: { template: "spend", outcome: "query_memory_exceeded" },
        value: 0,
      });
    });
  });

  describe("given two statements that differ only in their whitespace", () => {
    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("hashes them alike, and a different statement differently", () => {
      expect(hashOf("SELECT 1\n  FROM t ")).toBe(hashOf("SELECT 1 FROM t"));
      expect(hashOf("SELECT 2 FROM t")).not.toBe(hashOf("SELECT 1 FROM t"));
      expect(hashOf("SELECT 1 FROM t")).toMatch(/^[0-9a-f]{16}$/);
    });
  });

  describe("given the deployment secret the query hash is keyed from", () => {
    const statement = "SELECT 1 FROM t";

    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("hashes a statement alike under the same secret, and differently under another", () => {
      const other = langWatchQLQueryHashKey("another-deployment-secret");

      expect(
        langWatchQLQueryHash({ sql: statement, key: langWatchQLQueryHashKey(TEST_SESSION_SECRET) }),
      ).toBe(hashOf(statement));
      expect(langWatchQLQueryHash({ sql: statement, key: other })).not.toBe(hashOf(statement));
    });

    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("never keys the hash with the secret itself, as api-key's pepper hash does", () => {
      const underTheSecretItself = createHmac("sha256", TEST_SESSION_SECRET)
        .update(statement)
        .digest("hex")
        .slice(0, 16);

      expect(hashOf(statement)).not.toBe(underTheSecretItself);
    });

    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("refuses to start when no deployment secret is set, rather than hashing unkeyed", async () => {
      await expect(analyticsApp({})).rejects.toBeInstanceOf(ConfigParseError);
    });

    /** @scenario "Telemetry: the query log line says who ran it and how it ended" */
    it("keys from API_KEY_PEPPER first, then CREDENTIALS_SECRET, then NEXTAUTH_SECRET", async () => {
      const app = await analyticsApp({
        API_KEY_PEPPER: "pepper",
        CREDENTIALS_SECRET: "credentials",
        NEXTAUTH_SECRET: TEST_SESSION_SECRET,
      });
      const refused = "SELECT * FROM system.tables";

      await app
        .executeLangWatchQL({
          project: { id: "project-1", lwqlKey: "key-1" },
          protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
          sql: refused,
          telemetry: { caller: "workbench" },
        })
        .catch(() => void 0);

      expect(lineNamed("LangWatchQL failed")).toMatchObject({
        queryHash: langWatchQLQueryHash({ sql: refused, key: langWatchQLQueryHashKey("pepper") }),
      });
    });
  });
});
